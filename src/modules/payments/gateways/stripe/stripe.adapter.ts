import type { IncomingHttpHeaders } from 'node:http';
import type Stripe from 'stripe';
import { requireEnv } from '@config/env';
import type { Currency } from '@domain/money';
import type { PaymentStatus } from '@domain/payment';
import { GatewayDeclinedError } from '@platform/errors/app-error';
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
import { callProvider } from '../provider-http';
import { stripeClient } from './stripe.client';

const capabilities: GatewayCapabilities = {
  methods: ['card'],
  currencies: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'],
  supportsPartialRefund: true,
  requiresHandoff: false, // 3-D Secure happens in-page, via the client secret
};

/**
 * Stripe's vocabulary → ours.
 *
 * The whole point of this table is that it is the only place in the service
 * where the string `requires_payment_method` appears. `canceled` is ambiguous
 * on its own — Stripe uses it both for a buyer who walked away and for an
 * intent that failed — so the presence of `last_payment_error` decides, in
 * `toResult` below.
 */
const STATUS: Record<Stripe.PaymentIntent.Status, PaymentStatus> = {
  requires_payment_method: 'created',
  requires_confirmation: 'requires_action',
  requires_action: 'requires_action',
  processing: 'processing',
  requires_capture: 'processing',
  succeeded: 'succeeded',
  canceled: 'cancelled',
};

function toResult(intent: Stripe.PaymentIntent): GatewayResult {
  const status = STATUS[intent.status];
  const error = intent.last_payment_error;

  return {
    gatewayReference: intent.id,
    // A cancelled intent carrying a payment error is a decline, not an
    // abandonment, and the buyer needs to be told which.
    status: status === 'cancelled' && error != null ? 'failed' : status,
    amountMinor: intent.amount,
    currency: intent.currency.toUpperCase() as Currency,
    raw: intent,
    ...(error == null
      ? {}
      : {
          failure: {
            code: error.code ?? 'card_error',
            message: error.message ?? 'Your card was declined.',
          },
        }),
  };
}

/**
 * Stripe's SDK errors → our taxonomy.
 *
 * A `StripeCardError` is the provider working correctly and saying no; it must
 * become a 402 and must not trip the circuit breaker. Everything else is an
 * outage until proven otherwise, which `callProvider` handles.
 */
function rethrow(cause: unknown): never {
  const error = cause as { type?: string; code?: string; message?: string };
  if (error.type === 'StripeCardError') {
    throw new GatewayDeclinedError(error.code ?? 'card_declined', error.message ?? 'Your card was declined.');
  }
  throw cause;
}

export const stripeAdapter: GatewayPort = {
  id: 'stripe',
  capabilities,
  supports: supportsFrom(capabilities),

  createPayment(input: CreatePaymentInput): Promise<GatewayResult> {
    return callProvider('stripe', async () => {
      const intent = await stripeClient()
        .paymentIntents.create(
          {
            amount: input.amount.amountMinor,
            currency: input.amount.currency.toLowerCase(),
            // Card only, and no redirect-based methods: this gateway's whole
            // value here is that it settles without a provider window.
            payment_method_types: ['card'],
            receipt_email: input.customer.email,
            description: `Promptly order ${input.metadata['orderId'] ?? ''}`.trim(),
            // Our payment id travels with the intent, so a webhook that arrives
            // with nothing but Stripe's own ids can still find its payment.
            metadata: { ...input.metadata, paymentId: input.reference },
          },
          // Stripe's own idempotency, keyed on the same value as ours. A retry
          // that reaches Stripe twice still creates one intent.
          { idempotencyKey: input.idempotencyKey },
        )
        .catch(rethrow);

      return toResult(intent);
    });
  },

  fetchStatus(gatewayReference: string): Promise<GatewayResult> {
    return callProvider('stripe', async () =>
      toResult(await stripeClient().paymentIntents.retrieve(gatewayReference).catch(rethrow)),
    );
  },

  refund(input: RefundInput): Promise<RefundResult> {
    return callProvider('stripe', async () => {
      const refund = await stripeClient()
        .refunds.create(
          {
            payment_intent: input.gatewayReference,
            amount: input.amount.amountMinor,
            reason: 'requested_by_customer',
          },
          { idempotencyKey: input.idempotencyKey },
        )
        .catch(rethrow);

      return {
        gatewayReference: refund.id,
        status: refund.status === 'succeeded' ? 'SUCCEEDED' : refund.status === 'failed' ? 'FAILED' : 'PENDING',
        amountMinor: refund.amount,
        currency: refund.currency.toUpperCase() as Currency,
        raw: refund,
      };
    });
  },

  /**
   * Verifies over the **raw** bytes.
   *
   * `constructEvent` recomputes the HMAC over exactly what Stripe sent. A body
   * that Express has parsed and re-serialised will not match — which is why the
   * webhook router mounts before `express.json()` (SRS FR-5.32).
   */
  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders): VerifiedWebhook {
    const signature = headers['stripe-signature'];
    if (typeof signature !== 'string') {
      return { valid: false, eventId: '', eventType: '', event: null };
    }

    let event: Stripe.Event;
    try {
      event = stripeClient().webhooks.constructEvent(
        rawBody,
        signature,
        requireEnv('STRIPE_WEBHOOK_SECRET'),
      );
    } catch (cause) {
      logger.warn({ err: cause }, 'stripe webhook signature verification failed');
      return { valid: false, eventId: '', eventType: '', event: null };
    }

    const base = { valid: true, eventId: event.id, eventType: event.type, event };

    // Only PaymentIntent events move a payment. Everything else is recorded and
    // ignored — acknowledged, so Stripe stops retrying, and acted on by nothing.
    if (!event.type.startsWith('payment_intent.')) return base;

    const intent = event.data.object as Stripe.PaymentIntent;
    const result = toResult(intent);

    return {
      ...base,
      ...(intent.metadata['paymentId'] === undefined
        ? {}
        : { paymentReference: intent.metadata['paymentId'] }),
      gatewayReference: result.gatewayReference,
      status: result.status,
      amountMinor: result.amountMinor,
      currency: result.currency,
      ...(result.failure === undefined ? {} : { failure: result.failure }),
    };
  },
};
