import type { OtpChallenge, OtpPurpose } from '@prisma/client';
import { prisma } from '@platform/db/prisma';

export type { OtpChallenge, OtpPurpose };

export interface CreateChallengeInput {
  identifier: string;
  codeHash: string;
  purpose: OtpPurpose;
  expiresAt: Date;
}

export function create(input: CreateChallengeInput): Promise<OtpChallenge> {
  return prisma.otpChallenge.create({ data: input });
}

/**
 * The newest live challenge for this identifier and purpose.
 *
 * Newest wins: requesting a second code invalidates the first in the buyer's
 * mind, and it must do the same here or the older code stays valid for its full
 * ten minutes in a message the buyer has already discarded.
 */
export function findLive(identifier: string, purpose: OtpPurpose): Promise<OtpChallenge | null> {
  return prisma.otpChallenge.findFirst({
    where: { identifier, purpose, consumedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
}

export function findLiveByHash(codeHash: string, purpose: OtpPurpose): Promise<OtpChallenge | null> {
  return prisma.otpChallenge.findFirst({
    where: { codeHash, purpose, consumedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
}

export async function recordAttempt(id: string): Promise<number> {
  const row = await prisma.otpChallenge.update({
    where: { id },
    data: { attempts: { increment: 1 } },
    select: { attempts: true },
  });
  return row.attempts;
}

/**
 * Consumes a challenge, once.
 *
 * Conditional on `consumedAt` still being null so two concurrent verifications
 * of the same code cannot both succeed — which for a password-reset token would
 * mean two people setting a password from one email.
 */
export async function consume(id: string): Promise<boolean> {
  const result = await prisma.otpChallenge.updateMany({
    where: { id, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  return result.count === 1;
}

/** Supersedes every outstanding challenge before a new one is issued. */
export async function invalidateOutstanding(
  identifier: string,
  purpose: OtpPurpose,
): Promise<void> {
  await prisma.otpChallenge.updateMany({
    where: { identifier, purpose, consumedAt: null },
    data: { consumedAt: new Date() },
  });
}

export async function deleteExpired(now = new Date()): Promise<number> {
  const result = await prisma.otpChallenge.deleteMany({ where: { expiresAt: { lt: now } } });
  return result.count;
}
