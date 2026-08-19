import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';
import { requireEnv } from '@config/env';
import type { Currency } from '@domain/money';
import type { PaymentStatus } from '@domain/payment';
import { UnprocessableError, ValidationError } from '@platform/errors/app-error';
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

const API = 'https://api.razorpay.com/v1';

const capabilities: GatewayCapabilities = {
  methods: ['card', 'upi', 'netbanking', 'wallet'],
  // Razorpay settles domestic Indian rupees. Listing anything else here would
  // let the checkout picker offer a route the provider then refuses.
  currencies: ['INR'],
  supportsPartialRefund: true,
  requiresHandoff: true, // the buyer completes in Razorpay's own checkout window
};

/** Razorpay quotes minor units directly, like we do. No conversion anywhere. */
const RazorpayOrderSchema = z.object({
  id: z.string(),
  status: z.enum(['created', 'attempted', 'paid']),
  amount: z.number().int(),
  currency: z.string(),
  created_at: z.number().int(),
  notes: z.record(z.string()).optional(),
});
type RazorpayOrder = z.infer<typeof RazorpayOrderSchema>;

const STATUS: Record<RazorpayOrder['status'], PaymentStatus> = {
  created: 'created',
  attempted: 'processing',
  paid: 'succeeded',
};

function authHeader(): string {
  const credentials = `${requireEnv('RAZORPAY_KEY_ID')}:${requireEnv('RAZORPAY_KEY_SECRET')}`;
  return `Basic ${Buffer.from(credentials).toString('base64')}`;
}

function toResult(order: RazorpayOrder): GatewayResult {
  return {
    gatewayReference: order.id,
    status: STATUS[order.status],
    amountMinor: order.amount,
    currency: order.currency.toUpperCase() as Currency,
    raw: order,
  };
}

/** HMAC-SHA256 hex, constant-time compared. Razorpay signs everything this way. */
function signatureMatches(payload: string, expected: string, secret: string): boolean {
  const computed = createHmac('sha256', secret).update(payload).digest('hex');
  const a = Buffer.from(computed);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const ReturnPayloadSchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

export const razorpayAdapter: GatewayPort = {
  id: 'razorpay',
  capabilities,
  supports: supportsFrom(capabilities),

  async createPayment(input: CreatePaymentInput): Promise<GatewayResult> {
    if (input.amount.currency !== 'INR') {
      throw new UnprocessableError('method_not_supported');
    }

    const payload = await providerFetch('razorpay', {
      method: 'POST',
      url: `${API}/orders`,
      headers: { Authorization: authHeader() },
      body: {
        amount: input.amount.amountMinor, // already minor units
        currency: input.amount.currency,
        receipt: input.reference,
        // `notes` is Razorpay's metadata bag and comes back on the webhook, so
        // an event carrying nothing but Razorpay's own ids still finds us.
        notes: { ...input.metadata, paymentId: input.reference },
      },
    });

    return toResult(RazorpayOrderSchema.parse(payload));
  },

  async fetchStatus(gatewayReference: string): Promise<GatewayResult> {
    const payload = await providerFetch('razorpay', {
      method: 'GET',
      url: `${API}/orders/${gatewayReference}`,
      headers: { Authorization: authHeader() },
    });
    return toResult(RazorpayOrderSchema.parse(payload));
  },

  /**
   * The handoff return.
   *
   * Razorpay hands the buyer back to us with three fields, and the signature
   * over `order_id|payment_id` is the only evidence that the payment happened.
   * Trusting the ids without checking it would let anyone mark any order paid
   * by posting two strings.
   */
  async verifyReturn(payload: unknown): Promise<GatewayResult> {
    const parsed = ReturnPayloadSchema.parse(payload);
    const signed = `${parsed.razorpay_order_id}|${parsed.razorpay_payment_id}`;

    if (!signatureMatches(signed, parsed.razorpay_signature, requireEnv('RAZORPAY_KEY_SECRET'))) {
      throw new ValidationError('invalid_signature', {
        userMessage: 'We could not verify that payment. Please try again.',
      });
    }

    // The signature proves the buyer's claim. The order is then re-read from
    // Razorpay so the amount we settle is one they told us, not one we were
    // handed.
    return this.fetchStatus(parsed.razorpay_order_id);
  },

  async refund(input: RefundInput): Promise<RefundResult> {
    const payload = await providerFetch('razorpay', {
      method: 'POST',
      url: `${API}/payments/${input.gatewayReference}/refund`,
      headers: { Authorization: authHeader(), 'X-Razorpay-Idempotency': input.idempotencyKey },
      body: { amount: input.amount.amountMinor, speed: 'normal' },
    });

    const refund = z
      .object({
        id: z.string(),
        status: z.enum(['pending', 'processed', 'failed']),
        amount: z.number().int(),
        currency: z.string(),
      })
      .parse(payload);

    return {
      gatewayReference: refund.id,
      status: refund.status === 'processed' ? 'SUCCEEDED' : refund.status === 'failed' ? 'FAILED' : 'PENDING',
      amountMinor: refund.amount,
      currency: refund.currency.toUpperCase() as Currency,
      raw: refund,
    };
  },

  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders): VerifiedWebhook {
    const signature = headers['x-razorpay-signature'];
    if (typeof signature !== 'string') {
      return { valid: false, eventId: '', eventType: '', event: null };
    }

    // Signed over the raw body, verbatim.
    if (!signatureMatches(rawBody.toString('utf8'), signature, requireEnv('RAZORPAY_WEBHOOK_SECRET'))) {
      logger.warn('razorpay webhook signature verification failed');
      return { valid: false, eventId: '', eventType: '', event: null };
    }

    const event = JSON.parse(rawBody.toString('utf8')) as {
      event?: string;
      payload?: { order?: { entity?: unknown }; payment?: { entity?: unknown } };
    };

    const eventType = event.event ?? 'unknown';
    // Razorpay does not send an event id in the body; the signature over the
    // exact bytes is what makes this stable, so it doubles as the dedupe key.
    const eventId = createHmac('sha256', 'razorpay-event-id').update(rawBody).digest('hex');

    const base = { valid: true, eventId, eventType, event };

    const orderEntity = event.payload?.order?.entity;
    if (orderEntity === undefined) return base;

    const order = RazorpayOrderSchema.safeParse(orderEntity);
    if (!order.success) return base;

    const result = toResult(order.data);
    return {
      ...base,
      ...(order.data.notes?.['paymentId'] === undefined
        ? {}
        : { paymentReference: order.data.notes['paymentId'] }),
      gatewayReference: result.gatewayReference,
      status: result.status,
      amountMinor: result.amountMinor,
      currency: result.currency,
    };
  },
};
