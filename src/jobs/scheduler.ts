import { deleteExpiredIdempotencyRecords } from '@platform/middleware/idempotency';
import { logger } from '@platform/logging/logger';
import { deleteExpiredGuestCarts } from '@modules/cart/cart.repository';
import { expireStaleOrders } from '@modules/checkout/order.repository';
import { deleteExpired as deleteExpiredOtp } from '@modules/identity/otp.repository';
import { deleteExpired as deleteExpiredSessions } from '@modules/identity/session.repository';
import { reconcile } from '@modules/payments/reconciliation.job';

/**
 * In-process schedules.
 *
 * Deployed, these become ECS scheduled tasks (DEVOPS.md §5.4) so they do not
 * multiply with the service's autoscaling. Running them in-process here is what
 * makes reconciliation work on a laptop and in a single-task staging
 * environment, which is where a missed webhook is most likely to be discovered.
 *
 * Every job is individually guarded: one throwing must not stop the interval
 * and take the others down with it.
 */
const FIFTEEN_MINUTES = 15 * 60_000;
const ONE_HOUR = 3_600_000;

const timers: NodeJS.Timeout[] = [];

function every(intervalMs: number, name: string, job: () => Promise<unknown>): void {
  const timer = setInterval(() => {
    void job().catch((cause: unknown) => logger.error({ err: cause, job: name }, 'scheduled job failed'));
  }, intervalMs);
  // Unreferenced, so a pending timer cannot hold the process open through a
  // graceful shutdown.
  timer.unref();
  timers.push(timer);
}

export function startScheduledJobs(): void {
  every(FIFTEEN_MINUTES, 'reconcile', reconcile);

  every(ONE_HOUR, 'expire-orders', async () => {
    const expired = await expireStaleOrders();
    if (expired > 0) logger.info({ expired }, 'expired stale orders');
  });

  every(ONE_HOUR, 'prune', async () => {
    const [carts, sessions, otps, idempotency] = await Promise.all([
      deleteExpiredGuestCarts(),
      deleteExpiredSessions(),
      deleteExpiredOtp(),
      deleteExpiredIdempotencyRecords(),
    ]);
    logger.info({ carts, sessions, otps, idempotency }, 'pruned expired records');
  });

  logger.info('scheduled jobs started');
}

export function stopScheduledJobs(): void {
  for (const timer of timers) clearInterval(timer);
  timers.length = 0;
}
