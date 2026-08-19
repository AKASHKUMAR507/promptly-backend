import type { Session } from '@prisma/client';
import { prisma } from '@platform/db/prisma';

export type { Session };

export interface CreateSessionInput {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  userAgent: string | undefined;
  ipAddress: string | undefined;
  expiresAt: Date;
}

export function create(input: CreateSessionInput): Promise<Session> {
  return prisma.session.create({
    data: {
      id: input.id,
      userId: input.userId,
      familyId: input.familyId,
      tokenHash: input.tokenHash,
      ...(input.userAgent === undefined ? {} : { userAgent: input.userAgent }),
      ...(input.ipAddress === undefined ? {} : { ipAddress: input.ipAddress }),
      expiresAt: input.expiresAt,
    },
  });
}

export function findByHash(tokenHash: string): Promise<Session | null> {
  return prisma.session.findUnique({ where: { tokenHash } });
}

/**
 * Marks a refresh token as spent.
 *
 * Conditional on `rotatedAt` still being null, so two simultaneous refreshes
 * cannot both succeed: the loser updates zero rows and is treated as reuse.
 * Without the condition, a double-click on a returning tab would mint two live
 * families from one token.
 */
export async function markRotated(sessionId: string): Promise<boolean> {
  const result = await prisma.session.updateMany({
    where: { id: sessionId, rotatedAt: null, revokedAt: null },
    data: { rotatedAt: new Date() },
  });
  return result.count === 1;
}

/**
 * Reuse detection's blunt instrument.
 *
 * A replayed token means either an attacker or a race we cannot distinguish
 * from one, so every session sharing the family dies. A false positive costs
 * one login; a false negative costs the account.
 */
export async function revokeFamily(familyId: string): Promise<number> {
  const result = await prisma.session.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

export async function revokeById(sessionId: string): Promise<void> {
  await prisma.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/** Used by password reset: a new password invalidates every existing session. */
export async function revokeAllForUser(userId: string): Promise<number> {
  const result = await prisma.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

export async function deleteExpired(now = new Date()): Promise<number> {
  const result = await prisma.session.deleteMany({ where: { expiresAt: { lt: now } } });
  return result.count;
}
