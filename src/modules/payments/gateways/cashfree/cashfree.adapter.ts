import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';
import { env, requireEnv } from '@config/env';
import { fromDecimalString, toDecimalString, type Currency } from '@domain/money';
import type { PaymentStatus } from '@domain/payment';
import { ValidationError } from '@platform/errors/app-error';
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

const API_VERSION = '2023-08-01';

function apiBase(): string {
  return env.CASHFREE_MODE === 'production'
    ? 'https://api.cashfree.com/pg'
    : 'https://sandbox.cashfree.com/pg';
}

const capabilities: GatewayCapabilities = {
  methods: ['card', 'upi', 'netbanking', 'wallet'],
  currencies: ['INR'],
  supportsPartialRefund: true,
  requiresHandoff: true,
};

/**
 * Cashfree quotes `order_amount` as a **decimal major-unit number** — 1198.00,
 * not 119800.
 *
 * It arrives as a JSON number, which is a float, so it is turned into a string
 * before parsing rather than multiplied. `1198.00 * 100` is fine and
 * `11.07 * 100` is 1106.9999999999998; the difference between those two is a
 * paise, and a paise in the wrong direction is a mismatched settlement.
 */
const CashfreeOrderSchema = z.object({
  order_id: z.string(),
  cf_order_id: z.union([z.string(), z.number()]).transform(String),
  order_status: z.string(),
  order_amount: z.number(),
  order_currency: z.string(),
  payment_session_id: z.string().nullish(),
  order_tags: z.record(z.string()).nullish(),
  created_at: z.string().optional(),
});
type CashfreeOrder = z.infer<typeof CashfreeOrderSchema>;

const STATUS: Record<string, PaymentStatus> = {
  ACTIVE: 'created',
  PAID: 'succeeded',
  EXPIRED: 'cancelled',
  TERMINATED: 'cancelled',
  TERMINATION_REQUESTED: 'processing',
};

/**
 * The frontend's `CashfreeOrderSchema` accepts four statuses and
 * `TERMINATION_REQUESTED` is not one of them, so it is normalised here.
 *
 * This is the one place an adapter edits a provider payload rather than
 * translating it, and it is deliberate: the alternative is a checkout that
 * fails to parse a response and blanks the screen over a transient state the
 * buyer cannot act on either way.
 */
function wireStatus(status: string): string {
  return status === 'TERMINATION_REQUESTED' ? 'TERMINATED' : status;
}

function headers(): Record<string, string> {
  return {
    'x-api-version': API_VERSION,
    'x-client-id': requireEnv('CASHFREE_APP_ID'),
    'x-client-secret': requireEnv('CASHFREE_SECRET_KEY'),
  };
}

function toResult(order: CashfreeOrder): GatewayResult {
  const currency = order.order_currency.toUpperCase() as Currency;
  return {
    gatewayReference: order.order_id,
    status: STATUS[order.order_status] ?? 'processing',
    // Stringified first, then parsed on the point. Never multiplied.
    amountMinor: fromDecimalString(order.order_amount.toFixed(2), currency),
    currency,
    raw: { ...order, order_status: wireStatus(order.order_status) },
  };
}

export const cashfreeAdapter: GatewayPort = {
  id: 'cashfree',
  capabilities,
  supports: supportsFrom(capabilities),

  async createPayment(input: CreatePaymentInput): Promise<GatewayResult> {
    const payload = await providerFetch('cashfree', {
      method: 'POST',
      url: `${apiBase()}/orders`,
      headers: { ...headers(), 'x-idempotency-key': input.idempotencyKey },
      body: {
        order_id: `promptly_${input.reference}`,
        order_amount: Number(toDecimalString(input.amount.amountMinor, input.amount.currency)),
        order_currency: input.amount.currency,
        customer_details: {
          customer_id: input.customer.id,
          customer_name: input.customer.name,
          customer_email: input.customer.email,
          ...(input.customer.phone === undefined ? {} : { customer_phone: input.customer.phone }),
        },
        order_meta: { return_url: `${input.returnUrl}?cf_order_id={order_id}` },
        // Echoed back on the webhook, so an event finds its payment.
        order_tags: { ...input.metadata, paymentId: input.reference },
      },
    });

    return toResult(CashfreeOrderSchema.parse(payload));
  },

  async fetchStatus(gatewayReference: string): Promise<GatewayResult> {
    const payload = await providerFetch('cashfree', {
      method: 'GET',
      url: `${apiBase()}/orders/${gatewayReference}`,
      headers: headers(),
    });
    return toResult(CashfreeOrderSchema.parse(payload));
  },

  /**
   * Cashfree's return carries no signature of its own — the buyer simply
   * arrives back with an order id. So the order is re-read from Cashfree and
   * their answer is the evidence, rather than anything the browser presented.
   */
  async verifyReturn(payload: unknown): Promise<GatewayResult> {
    const parsed = z.object({ order_id: z.string().min(1) }).safeParse(payload);
    if (!parsed.success) throw new ValidationError('invalid_return_payload');
    return this.fetchStatus(parsed.data.order_id);
  },

  async refund(input: RefundInput): Promise<RefundResult> {
    const payload = await providerFetch('cashfree', {
      method: 'POST',
      url: `${apiBase()}/orders/${input.gatewayReference}/refunds`,
      headers: headers(),
      body: {
        refund_id: input.idempotencyKey,
        refund_amount: Number(toDecimalString(input.amount.amountMinor, input.amount.currency)),
        refund_note: input.reason,
      },
    });

    const refund = z
      .object({
        cf_refund_id: z.union([z.string(), z.number()]).transform(String),
        refund_status: z.enum(['PENDING', 'SUCCESS', 'CANCELLED', 'ONHOLD']),
        refund_amount: z.number(),
        refund_currency: z.string(),
      })
      .parse(payload);

    const currency = refund.refund_currency.toUpperCase() as Currency;
    return {
      gatewayReference: refund.cf_refund_id,
      status:
        refund.refund_status === 'SUCCESS'
          ? 'SUCCEEDED'
          : refund.refund_status === 'CANCELLED'
            ? 'FAILED'
            : 'PENDING',
      amountMinor: fromDecimalString(refund.refund_amount.toFixed(2), currency),
      currency,
      raw: refund,
    };
  },

  /**
   * Cashfree signs `timestamp + rawBody` with the secret key, base64.
   *
   * The timestamp is part of the signed material and is also checked for skew:
   * without that, a signature captured once stays replayable forever, and
   * signature verification would only prove the message was ours at some point
   * in history rather than that it is current.
   */
  verifyWebhook(rawBody: Buffer, incoming: IncomingHttpHeaders): VerifiedWebhook {
    const signature = incoming['x-webhook-signature'];
    const timestamp = incoming['x-webhook-timestamp'];

    if (typeof signature !== 'string' || typeof timestamp !== 'string') {
      return { valid: false, eventId: '', eventType: '', event: null };
    }

    const skewSeconds = Math.abs(Date.now() / 1000 - Number(timestamp));
    if (!Number.isFinite(skewSeconds) || skewSeconds > 300) {
      logger.warn({ skewSeconds }, 'cashfree webhook timestamp outside the 5 minute window');
      return { valid: false, eventId: '', eventType: '', event: null };
    }

    const computed = createHmac('sha256', requireEnv('CASHFREE_SECRET_KEY'))
      .update(timestamp + rawBody.toString('utf8'))
      .digest('base64');

    const a = Buffer.from(computed);
    const b = Buffer.from(signature);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      logger.warn('cashfree webhook signature verification failed');
      return { valid: false, eventId: '', eventType: '', event: null };
    }

    const event = JSON.parse(rawBody.toString('utf8')) as {
      type?: string;
      data?: { order?: unknown };
    };

    const base = {
      valid: true,
      // Cashfree sends no event id; the signature is unique per delivery and is
      // the natural dedupe key.
      eventId: computed,
      eventType: event.type ?? 'unknown',
      event,
    };

    const order = CashfreeOrderSchema.safeParse(event.data?.order);
    if (!order.success) return base;

    const result = toResult(order.data);
    return {
      ...base,
      ...(order.data.order_tags?.['paymentId'] === undefined
        ? {}
        : { paymentReference: order.data.order_tags['paymentId'] }),
      gatewayReference: result.gatewayReference,
      status: result.status,
      amountMinor: result.amountMinor,
      currency: result.currency,
    };
  },
};
