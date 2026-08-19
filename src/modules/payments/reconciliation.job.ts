import { redis } from '@platform/cache/redis';
import { logger } from '@platform/logging/logger';
import { alerts } from './alerts';
import { gatewayRegistry } from './gateways/gateway.registry';
import { canTransition } from './payment-machine';
import * as paymentRepository from './payment.repository';
import type { PaymentRecord } from './payment.repository';
import { settlePayment } from './settlement.service';

/** Old enough that a webhook should have arrived, young enough to still matter. */
const STALE_AFTER_MINUTES = 10;
const GIVE_UP_AFTER_HOURS = 24;
const BATCH_SIZE = 200;
const LOCK_TTL_MS = 30_000;

/**
 * The safety net.
 *
 * Webhooks are the fast path and they are not a guarantee: a provider can drop
 * one, a deploy can land mid-delivery, a network can partition. Without this
 * job, any of those means a buyer who paid and owns nothing — a correctness
 * failure. With it, the same event means a buyer who waits up to fifteen
 * minutes. **That is the trade this job exists to make.**
 *
 * It settles through the same `settlePayment` transaction the webhook uses and
 * moves states through the same state machine, so there is no second, subtly
 * different settlement path to keep in sync. The only difference that reaches
 * the record is `source: RECONCILIATION` on the `PaymentEvent`, which is how an
 * operator can tell afterwards that a webhook was missed.
 */
export async function reconcile(now = new Date()): Promise<{ examined: number; settled: number }> {
  const cutoff = new Date(now.getTime() - STALE_AFTER_MINUTES * 60_000);
  const stale = await paymentRepository.findNonTerminalOlderThan(cutoff, BATCH_SIZE);

  let settled = 0;
  for (const payment of stale) {
    const lock = await acquireLock(payment.id);
    // A cross-container lock. Two ECS tasks running the schedule must not both
    // poke the provider about the same payment.
    if (!lock) continue;

    try {
      if (await reconcileOne(payment, now)) settled += 1;
    } catch (cause) {
      logger.error({ err: cause, paymentId: payment.id }, 'reconciliation failed for payment');
    } finally {
      await releaseLock(payment.id);
    }
  }

  if (stale.length > 0) {
    logger.info({ examined: stale.length, settled }, 'reconciliation sweep complete');
  }
  return { examined: stale.length, settled };
}

async function reconcileOne(payment: PaymentRecord, now: Date): Promise<boolean> {
  if (!gatewayRegistry.has(payment.gateway)) {
    logger.warn({ paymentId: payment.id, gateway: payment.gateway }, 'gateway no longer enabled; skipping');
    return false;
  }

  const gateway = gatewayRegistry.get(payment.gateway);
  const result = await gateway.fetchStatus(payment.gatewayReference);

  if (result.status === 'succeeded') {
    await settlePayment(payment.id, {
      amountMinor: result.amountMinor,
      currency: result.currency,
      gatewayReference: result.gatewayReference,
      raw: result.raw,
      source: 'RECONCILIATION',
    });
    return true;
  }

  if (result.status !== payment.status && canTransition(payment.status, result.status)) {
    await paymentRepository.transitionTo(
      payment,
      result.status,
      'RECONCILIATION',
      result.raw,
      result.failure,
    );
    return false;
  }

  // Still non-terminal a day later. The provider has had every chance; leaving
  // it open forever would mean a buyer with a charge that never resolves and no
  // failure they can act on (SRS FR-5.38).
  const ageHours = (now.getTime() - payment.createdAt.getTime()) / 3_600_000;
  if (ageHours >= GIVE_UP_AFTER_HOURS) {
    await paymentRepository.transitionTo(
      payment,
      'failed',
      'RECONCILIATION',
      { reason: 'expired_unsettled' },
      { code: 'expired_unsettled', message: 'This payment never completed.' },
    );
    alerts.paymentExpiredUnsettled(payment.id);
  }

  return false;
}

/**
 * A Redis lock, with a TTL so a task killed mid-sweep cannot hold a payment
 * hostage until someone notices.
 *
 * Redis being unavailable degrades this to "no lock", which is safe: settlement
 * is idempotent and the row lock inside the transaction is the real guarantee.
 * Redis is never a source of truth for money (SRS NFR-2.4).
 */
async function acquireLock(paymentId: string): Promise<boolean> {
  try {
    const result = await redis.set(`recon:${paymentId}`, '1', 'PX', LOCK_TTL_MS, 'NX');
    return result === 'OK';
  } catch (cause) {
    logger.warn({ err: cause }, 'reconciliation lock unavailable; proceeding without it');
    return true;
  }
}

async function releaseLock(paymentId: string): Promise<void> {
  try {
    await redis.del(`recon:${paymentId}`);
  } catch {
    // The TTL will clear it.
  }
}
