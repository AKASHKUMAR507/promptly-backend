import { Prisma } from '@prisma/client';
import { prisma } from './prisma';

export type Tx = Prisma.TransactionClient;

/**
 * The transaction boundary.
 *
 * ReadCommitted plus an explicit `SELECT … FOR UPDATE` where it matters, rather
 * than Serializable: settlement contends on exactly one payment row, and a row
 * lock is precise and cheap where serialisable isolation would push that
 * contention into application-level retry loops on the money path.
 *
 * The 15-second timeout is deliberate. Settlement does real work — a status
 * transition, an order update, an entitlement per line, a receipt number
 * allocation and an insert — and Prisma's 5-second default is tight enough to
 * abort a legitimate multi-line purchase under load.
 */
export function withTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(fn, {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    timeout: 15_000,
    maxWait: 5_000,
  });
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
