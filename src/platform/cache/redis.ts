import Redis from 'ioredis';
import { env } from '@config/env';
import { logger } from '@platform/logging/logger';

/**
 * Redis holds rate limits, hot catalogue pages, distributed locks and OTP
 * throttles.
 *
 * It is never a source of truth for money (SRS NFR-2.4). A total Redis loss
 * degrades throughput and disables rate limiting; it cannot lose a payment, an
 * entitlement or a receipt. Every consumer here is written so that a failure
 * falls back to doing the work rather than to refusing it.
 */
export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 2,
  enableReadyCheck: true,
  lazyConnect: true,
  retryStrategy: (times) => Math.min(times * 200, 2_000),
});

redis.on('error', (error: Error) => {
  logger.warn({ err: error }, 'redis error');
});

export async function connectRedis(): Promise<void> {
  if (redis.status === 'ready' || redis.status === 'connecting') return;
  await redis.connect();
  logger.debug('redis connected');
}

export async function disconnectRedis(): Promise<void> {
  await redis.quit();
}

export async function redisHealthy(): Promise<boolean> {
  try {
    return (await redis.ping()) === 'PONG';
  } catch (cause) {
    logger.error({ cause }, 'redis health check failed');
    return false;
  }
}
