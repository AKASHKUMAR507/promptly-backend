import { env } from '@config/env';
import { logger } from '@platform/logging/logger';
import { connectDatabase, disconnectDatabase } from '@platform/db/prisma';
import { connectRedis, disconnectRedis } from '@platform/cache/redis';
import { startScheduledJobs, stopScheduledJobs } from './jobs/scheduler';
import { createApp } from './app';

async function main(): Promise<void> {
  await Promise.all([connectDatabase(), connectRedis()]);

  startScheduledJobs();

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'promptly-backend listening');
  });

  /**
   * Graceful shutdown.
   *
   * ECS sends SIGTERM, waits `stopTimeout` (40s), then SIGKILL. We stop
   * accepting, let in-flight requests finish, close dependencies, and keep a
   * hard stop as a backstop so a stuck connection cannot hold the task open
   * past the orchestrator's patience.
   */
  let shuttingDown = false;
  function shutdown(signal: string): void {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    stopScheduledJobs();

    const hardStop = setTimeout(() => {
      logger.error('drain exceeded 30s; exiting');
      process.exit(1);
    }, 30_000);
    hardStop.unref();

    server.close(() => {
      void (async () => {
        await Promise.allSettled([disconnectDatabase(), disconnectRedis()]);
        clearTimeout(hardStop);
        logger.info('shutdown complete');
        process.exit(0);
      })();
    });
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  logger.fatal({ err: error }, 'failed to start');
  process.exit(1);
});
