import { logger } from '@platform/logging/logger';

/**
 * Conditions a human has to know about.
 *
 * These are structured log lines with a stable `alert` field rather than calls
 * to a pager SDK, because the alerting rules live in CloudWatch (DEVOPS.md §8.3)
 * and a metric filter on a field is more durable than a vendor client compiled
 * into the money path. What matters is that each of these is *emitted* at the
 * exact moment the condition is detected, and never swallowed.
 */
export const alerts = {
  /**
   * The provider and our own record disagree about the money.
   *
   * This is the single most serious signal the system produces. It means either
   * a tampered callback or a genuine provider discrepancy, and settlement has
   * been refused pending a human.
   */
  paymentAmountMismatch(detail: {
    paymentId: string;
    expectedMinor: number;
    receivedMinor: number;
    expectedCurrency: string;
    receivedCurrency: string;
  }): void {
    logger.error({ alert: 'payment_amount_mismatch', ...detail }, 'payment amount mismatch; not settled');
  },

  /** Non-terminal for 24 hours. The buyer is owed an answer. */
  paymentExpiredUnsettled(paymentId: string): void {
    logger.error({ alert: 'payment_expired_unsettled', paymentId }, 'payment never reached a terminal state');
  },

  /** A webhook verified and understood, but its payment could not be found. */
  webhookOrphaned(detail: { gateway: string; eventId: string; reference?: string }): void {
    logger.error({ alert: 'webhook_orphaned', ...detail }, 'webhook could not be matched to a payment');
  },

  /** Settlement committed but the receipt or PDF work afterwards failed. */
  postSettlementJobFailed(detail: { paymentId: string; job: string; err: unknown }): void {
    logger.error({ alert: 'post_settlement_job_failed', ...detail }, 'post-settlement job failed');
  },
};
