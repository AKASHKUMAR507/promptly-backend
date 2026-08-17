import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';
import { env, requireEnv } from '@config/env';
import { fromDecimalString, toDecimalString, type Currency } from '@domain/money';
import type { PaymentStatus } from '@domain/payment';
import { logger } from '@platform/logging/logger';
import {
  supportsFrom,
  type CreatePaymentInput,
  type GatewayCapabilities,
  type GatewayPort,
  type GatewayResult,
  type RefundInput,
  type RefundResult,
  type VerifiedWebhook,
} from '../gateway.port';
import { providerFetch } from '../provider-http';

function apiBase(): string {
  return env.PAYPAL_MODE === 'live'
    ? 'https://api-m.paypal.com'
    : 'https://api-m.sandbox.paypal.com';
}

/**
 * PayPal does not settle INR.
 *
 * With the Phase 1 catalogue priced in rupees, that makes this whole adapter
 * unreachable in production — and correctly so. It drops out of
 * `availableMethods` by capability, not by a special case in the checkout, which
 * is the difference between a rule and a workaround. It is implemented and
 * tested for the moment the catalogue prices in another currency.
 */
const capabilities: GatewayCapabilities = {
  methods: ['paypal_account', 'card'],
  currencies: ['USD', 'EUR', 'GBP', 'AED', 'SGD'],
  supportsPartialRefund: true,
  requiresHandoff: true,
};

const PayPalOrderSchema = z.object({
  id: z.string(),
  status: z.enum(['CREATED', 'SAVED', 'APPROVED', 'VOIDED', 'COMPLETED', 'PAYER_ACTION_REQUIRED']),
  purchase_units: z
    .array(
      z.object({
        custom_id: z.string().optional(),
        amount: z.object({ currency_code: z.string(), value: z.string() }),
      }),
    )
    .nonempty(),
  links: z.array(z.object({ href: z.string().url(), rel: z.string() })).default([]),
  create_time: z.string().optional(),
});
type PayPalOrder = z.infer<typeof PayPalOrderSchema>;

const STATUS: Record<PayPalOrder['status'], PaymentStatus> = {
  CREATED: 'created',
  SAVED: 'created',
  // Approved but not captured — the buyer has agreed and the money has not
  // moved. `requires_action` is exactly that: something still has to happen.
  APPROVED: 'requires_action',
  PAYER_ACTION_REQUIRED: 'processing',
  COMPLETED: 'succeeded',
  VOIDED: 'cancelled',
};

/**
 * OAuth2 client-credentials, cached until shortly before expiry.
 *
 * Fetching a token per request would double every PayPal call's latency and
 * burn a rate limit that exists precisely to stop that.
 */
let cachedToken: { value: string; expiresAt: number } | null = null;

async function accessToken(): Promise<string> {
  if (cachedToken !== null && cachedToken.expiresAt > Date.now()) return cachedToken.value;

  const credentials = Buffer.from(
    `${requireEnv('PAYPAL_CLIENT_ID')}:${requireEnv('PAYPAL_CLIENT_SECRET')}`,
  ).toString('base64');

  const payload = await providerFetch('paypal', {
    method: 'POST',
    url: `${apiBase()}/v1/oauth2/token?grant_type=client_credentials`,
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
  });

  const token = z.object({ access_token: z.string(), expires_in: z.number() }).parse(payload);
  // Sixty seconds of margin, so a token cannot expire in flight.
  cachedToken = {
    value: token.access_token,
    expiresAt: Date.now() + (token.expires_in - 60) * 1000,
  };
  return cachedToken.value;
}

export function resetPayPalToken(): void {
  cachedToken = null;
}

/**
 * PayPal quotes decimal strings.
 *
 * `fromDecimalString` parses on the decimal point.
 * `Math.round(parseFloat(value) * 100)` is prohibited by PROJECT_GUIDE.md §5.1
 * and by an ESLint rule — it happens to work for `1198.00` and relies on the
 * binary representation of a float to do so, which is not a property to build a
 * payment system on.
 */
function toResult(order: PayPalOrder): GatewayResult {
  const unit = order.purchase_units[0];
  const currency = unit.amount.currency_code.toUpperCase() as Currency;

  return {
    gatewayReference: order.id,
    status: STATUS[order.status],
    amountMinor: fromDecimalString(unit.amount.value, currency),
    currency,
    raw: order,
  };
}

async function authorisedFetch(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<unknown> {
  return providerFetch('paypal', {
    method,
    url: `${apiBase()}${path}`,
    headers: { Authorization: `Bearer ${await accessToken()}`, ...extraHeaders },
    ...(body === undefined ? {} : { body }),
  });
}

export const paypalAdapter: GatewayPort = {
  id: 'paypal',
  capabilities,
  supports: supportsFrom(capabilities),

  async createPayment(input: CreatePaymentInput): Promise<GatewayResult> {
    const payload = await authorisedFetch(
      'POST',
      '/v2/checkout/orders',
      {
        intent: 'CAPTURE',
        purchase_units: [
          {
            // Our payment id, echoed back on the webhook.
            custom_id: input.reference,
            amount: {
              currency_code: input.amount.currency,
              value: toDecimalString(input.amount.amountMinor, input.amount.currency),
            },
          },
        ],
        payment_source: {
          paypal: {
            experience_context: {
              return_url: input.returnUrl,
              cancel_url: input.returnUrl,
              user_action: 'PAY_NOW',
            },
          },
        },
      },
      { 'PayPal-Request-Id': input.idempotencyKey },
    );

    return toResult(PayPalOrderSchema.parse(payload));
  },

  async fetchStatus(gatewayReference: string): Promise<GatewayResult> {
    const payload = await authorisedFetch('GET', `/v2/checkout/orders/${gatewayReference}`);
    return toResult(PayPalOrderSchema.parse(payload));
  },

  /**
   * PayPal authorises first and captures second, so `APPROVED` is not money.
   * This is the call that makes it money.
   */
  async capture(gatewayReference: string): Promise<GatewayResult> {
    const payload = await authorisedFetch(
      'POST',
      `/v2/checkout/orders/${gatewayReference}/capture`,
      {},
    );
    return toResult(PayPalOrderSchema.parse(payload));
  },

  async refund(input: RefundInput): Promise<RefundResult> {
    const payload = await authorisedFetch(
      'POST',
      `/v2/payments/captures/${input.gatewayReference}/refund`,
      {
        amount: {
          currency_code: input.amount.currency,
          value: toDecimalString(input.amount.amountMinor, input.amount.currency),
        },
      },
      { 'PayPal-Request-Id': input.idempotencyKey },
    );

    const refund = z
      .object({
        id: z.string(),
        status: z.enum(['CANCELLED', 'FAILED', 'PENDING', 'COMPLETED']),
        amount: z.object({ currency_code: z.string(), value: z.string() }),
      })
      .parse(payload);

    const currency = refund.amount.currency_code.toUpperCase() as Currency;
    return {
      gatewayReference: refund.id,
      status:
        refund.status === 'COMPLETED' ? 'SUCCEEDED' : refund.status === 'PENDING' ? 'PENDING' : 'FAILED',
      amountMinor: fromDecimalString(refund.amount.value, currency),
      currency,
      raw: refund,
    };
  },

  /**
   * PayPal is the odd one out: its signature cannot be checked locally.
   *
   * Verification is a call to PayPal's own `verify-webhook-signature` endpoint,
   * which is asynchronous — and this method is not. Rather than pretend, the
   * body is parsed and marked `valid: false` unless the route has already
   * verified it. `verifyPayPalWebhook` below is what the route calls.
   */
  verifyWebhook(rawBody: Buffer, _headers: IncomingHttpHeaders): VerifiedWebhook {
    return parsePayPalEvent(rawBody, false);
  },
};

function parsePayPalEvent(rawBody: Buffer, valid: boolean): VerifiedWebhook {
  const event = JSON.parse(rawBody.toString('utf8')) as {
    id?: string;
    event_type?: string;
    resource?: unknown;
  };

  const base = {
    valid,
    eventId: event.id ?? '',
    eventType: event.event_type ?? 'unknown',
    event,
  };

  const order = PayPalOrderSchema.safeParse(event.resource);
  if (!order.success) return base;

  const result = toResult(order.data);
  const customId = order.data.purchase_units[0].custom_id;

  return {
    ...base,
    ...(customId === undefined ? {} : { paymentReference: customId }),
    gatewayReference: result.gatewayReference,
    status: result.status,
    amountMinor: result.amountMinor,
    currency: result.currency,
  };
}

/**
 * The real PayPal verification, which needs the network.
 *
 * Exported separately because `GatewayPort.verifyWebhook` is synchronous by
 * design — every other provider signs with a shared secret and needs no round
 * trip, and making the whole port async to accommodate one provider would push
 * PayPal's peculiarity into all four adapters.
 */
export async function verifyPayPalWebhook(
  rawBody: Buffer,
  headers: IncomingHttpHeaders,
): Promise<VerifiedWebhook> {
  const required = [
    'paypal-transmission-id',
    'paypal-transmission-time',
    'paypal-transmission-sig',
    'paypal-cert-url',
    'paypal-auth-algo',
  ] as const;

  if (required.some((header) => typeof headers[header] !== 'string')) {
    logger.warn('paypal webhook missing transmission headers');
    return parsePayPalEvent(rawBody, false);
  }

  const payload = await authorisedFetch('POST', '/v1/notifications/verify-webhook-signature', {
    transmission_id: headers['paypal-transmission-id'],
    transmission_time: headers['paypal-transmission-time'],
    cert_url: headers['paypal-cert-url'],
    auth_algo: headers['paypal-auth-algo'],
    transmission_sig: headers['paypal-transmission-sig'],
    webhook_id: requireEnv('PAYPAL_WEBHOOK_ID'),
    webhook_event: JSON.parse(rawBody.toString('utf8')) as unknown,
  });

  const outcome = z.object({ verification_status: z.string() }).safeParse(payload);
  const verified = outcome.success && outcome.data.verification_status === 'SUCCESS';
  if (!verified) logger.warn('paypal webhook signature verification failed');

  return parsePayPalEvent(rawBody, verified);
}
