import express, { Router } from 'express';
import { GatewayIdSchema, type GatewayId } from '@domain/payment';
import { asyncHandler } from '@platform/http/async-handler';
import { logger } from '@platform/logging/logger';
import { alerts } from './alerts';
import { gatewayRegistry } from './gateways/gateway.registry';
import type { VerifiedWebhook } from './gateways/gateway.port';
import { verifyPayPalWebhook } from './gateways/paypal/paypal.adapter';
import { canTransition } from './payment-machine';
import * as paymentRepository from './payment.repository';
import { settlePayment } from './settlement.service';
import { markStatus, recordOnce } from './webhook.repository';

/**
 * Webhooks. Mounted in `app.ts` **before** `express.json()`.
 *
 * Provider signatures are computed over the exact bytes sent. A body that
 * Express has parsed and re-serialised will not match — key order changes,
 * whitespace disappears — and every webhook in the system would fail
 * verification (SRS FR-5.32, FR-5.34). This is the single most commonly broken
 * line in a payments backend, which is why `app.ts` reserves the mount point
 * rather than leaving it to be added in the right place later.
 *
 * These routes are unauthenticated: the signature **is** the credential. They
 * are also unrated — providers retry, and throttling a retry causes exactly the
 * duplicate delivery the dedupe record then has to absorb.
 */
export const webhookRouter: Router = Router();

webhookRouter.post(
  '/webhooks/:gateway',
  express.raw({ type: '*/*', limit: '1mb' }),
  asyncHandler(async (req, res) => {
    const parsed = GatewayIdSchema.safeParse(req.params['gateway']);
    if (!parsed.success) {
      res.status(404).json({ error: { code: 'unknown_gateway' } });
      return;
    }
    const gatewayId = parsed.data;

    if (!gatewayRegistry.has(gatewayId)) {
      // Not enabled here. Answering 200 would tell a provider we accepted
      // something we cannot verify; 404 is the truth.
      res.status(404).json({ error: { code: 'gateway_not_enabled' } });
      return;
    }

    const rawBody = req.body as Buffer;
    const verified = await verify(gatewayId, rawBody, req.headers);

    if (!verified.valid) {
      logger.warn({ gateway: gatewayId }, 'webhook signature verification failed');
      res.status(400).json({ error: { code: 'invalid_signature' } });
      return;
    }

    // ── Deduplicate before doing anything ────────────────────────────────
    // The unique index on (gateway, eventId) is what makes a redelivered event
    // a no-op (SRS FR-5.33). Settlement is idempotent too, so this is the
    // second of two independent defences rather than the only one.
    const first = await recordOnce(gatewayId, {
      eventId: verified.eventId,
      eventType: verified.eventType,
      payload: verified.event,
    });
    if (!first) {
      res.status(200).json({ received: true, duplicate: true });
      return;
    }

    // ── Acknowledge fast, process behind the record ──────────────────────
    // Providers retry anything slower than a few seconds, and a retry storm on
    // a slow settlement is how one event becomes twelve.
    res.status(200).json({ received: true });

    await process(gatewayId, verified).catch((cause: unknown) => {
      logger.error({ err: cause, gateway: gatewayId, eventId: verified.eventId }, 'webhook processing failed');
      return markStatus(gatewayId, verified.eventId, 'FAILED', String(cause));
    });
  }),
);

/**
 * PayPal cannot verify locally — its signature check is a call to PayPal.
 *
 * Every other provider signs with a shared secret, so `GatewayPort.verifyWebhook`
 * is synchronous by design. Rather than make all four adapters async to suit
 * one, PayPal is routed to its own asynchronous verifier here.
 */
async function verify(
  gatewayId: GatewayId,
  rawBody: Buffer,
  headers: express.Request['headers'],
): Promise<VerifiedWebhook> {
  if (gatewayId === 'paypal') return verifyPayPalWebhook(rawBody, headers);
  return Promise.resolve(gatewayRegistry.get(gatewayId).verifyWebhook(rawBody, headers));
}

/**
 * Applies a verified event to its payment.
 *
 * Finding the payment is deliberately layered: the reference we planted in the
 * provider's own metadata first, the provider's reference second. The first is
 * exact; the second still works if a provider drops metadata on some event
 * types, which they do.
 */
async function process(gatewayId: GatewayId, verified: VerifiedWebhook): Promise<void> {
  if (verified.status === undefined) {
    // Verified, recorded, and not about a payment. Acknowledged so the provider
    // stops retrying, and acted on by nothing.
    await markStatus(gatewayId, verified.eventId, 'IGNORED');
    return;
  }

  const payment =
    (verified.paymentReference === undefined
      ? null
      : await paymentRepository.byId(verified.paymentReference)) ??
    (verified.gatewayReference === undefined
      ? null
      : await paymentRepository.byGatewayReference(gatewayId, verified.gatewayReference));

  if (payment === null) {
    alerts.webhookOrphaned({
      gateway: gatewayId,
      eventId: verified.eventId,
      ...(verified.paymentReference === undefined ? {} : { reference: verified.paymentReference }),
    });
    await markStatus(gatewayId, verified.eventId, 'FAILED', 'no matching payment');
    return;
  }

  if (verified.status === 'succeeded') {
    const settled = await settlePayment(payment.id, {
      amountMinor: verified.amountMinor ?? 0,
      currency: verified.currency ?? payment.currency,
      gatewayReference: verified.gatewayReference ?? payment.gatewayReference,
      raw: verified.event,
      source: 'WEBHOOK',
      eventId: verified.eventId,
    });

    // Only on a real settlement. A refused mismatch has already written
    // MISMATCHED on this row, and overwriting it would erase the only signal
    // that a provider disagreed with us about the money.
    if (settled) await markStatus(gatewayId, verified.eventId, 'PROCESSED');
    return;
  }

  if (verified.status !== payment.status && canTransition(payment.status, verified.status)) {
    await paymentRepository.transitionTo(
      payment,
      verified.status,
      'WEBHOOK',
      verified.event,
      verified.failure,
    );
    await markStatus(gatewayId, verified.eventId, 'PROCESSED');
    return;
  }

  // Out of order, or already past this state. Recorded, not applied.
  await markStatus(gatewayId, verified.eventId, 'IGNORED');
}
