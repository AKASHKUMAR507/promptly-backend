import { PrismaClient } from '@prisma/client';
import { env, isProduction, isTest } from '@config/env';
import { logger } from '@platform/logging/logger';

/**
 * The one Prisma client.
 *
 * `DATABASE_URL` must be Neon's POOLED endpoint in deployed environments, with
 * `?pgbouncer=true&connection_limit=10`. Connection count — not CPU — is the
 * first bottleneck this system will hit, and the arithmetic tying
 * `connection_limit` to the autoscaling ceiling is fixed policy in
 * DEVOPS.md §6.2. Raising the ceiling means re-checking that table.
 */
export const prisma = new PrismaClient({
  datasources: { db: { url: env.DATABASE_URL } },
  log: isProduction || isTest ? ['warn', 'error'] : ['warn', 'error'],
});

export async function connectDatabase(): Promise<void> {
  await prisma.$connect();
  logger.debug('database connected');
}

export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect();
}

export async function databaseHealthy(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch (cause) {
    logger.error({ cause }, 'database health check failed');
    return false;
  }
}
