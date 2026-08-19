import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '@config/env';
import { UnauthorizedError } from '@platform/errors/app-error';
import { randomToken, sha256 } from '@platform/crypto/hash';
import { logger } from '@platform/logging/logger';
import * as sessionRepository from './session.repository';
import * as userRepository from './user.repository';

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface SessionContext {
  ip: string | undefined;
  userAgent: string | undefined;
}

function addDays(from: Date, days: number): Date {
  return new Date(from.getTime() + days * 86_400_000);
}

/**
 * Mints an access/refresh pair and records the refresh side.
 *
 * The access token carries `sub`, `sid` and `role` and nothing else. No email,
 * no name, and above all no entitlement claim: ownership is a database read on
 * every request (SRS FR-6.3), because a claim baked into a 15-minute token
 * could not be revoked when a refund lands.
 */
async function mintPair(
  user: userRepository.User,
  familyId: string,
  ctx: SessionContext,
): Promise<IssuedTokens> {
  const sid = randomUUID();

  const accessToken = jwt.sign({ sub: user.id, sid, role: user.role }, env.JWT_PRIVATE_KEY, {
    algorithm: 'RS256',
    expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  });

  // Opaque and ≥256 bits. Only its hash is stored, so a database disclosure
  // does not hand an attacker a working session.
  const refreshToken = randomToken(32);
  await sessionRepository.create({
    id: sid,
    userId: user.id,
    familyId,
    tokenHash: sha256(refreshToken),
    userAgent: ctx.userAgent,
    ipAddress: ctx.ip,
    expiresAt: addDays(new Date(), env.REFRESH_TOKEN_TTL_DAYS),
  });

  return { accessToken, refreshToken, expiresIn: env.ACCESS_TOKEN_TTL_SECONDS };
}

/** A brand-new family: signup, login, or a Google sign-in. */
export function issueSession(
  user: userRepository.User,
  ctx: SessionContext,
): Promise<IssuedTokens> {
  return mintPair(user, randomUUID(), ctx);
}

/**
 * Rotation with reuse detection.
 *
 * Presenting a token that was already rotated means one of two things: a replay
 * attack, or a stolen token racing the legitimate holder. Both are answered the
 * same way — kill the entire family and make everyone log in again.
 */
export async function rotate(presented: string, ctx: SessionContext): Promise<IssuedTokens> {
  const session = await sessionRepository.findByHash(sha256(presented));
  if (session === null) throw new UnauthorizedError('invalid_refresh_token');

  if (session.rotatedAt !== null || session.revokedAt !== null) {
    const revoked = await sessionRepository.revokeFamily(session.familyId);
    logger.warn(
      { userId: session.userId, familyId: session.familyId, revoked },
      'refresh token reuse detected; family revoked',
    );
    throw new UnauthorizedError('invalid_refresh_token');
  }

  if (session.expiresAt < new Date()) throw new UnauthorizedError('refresh_token_expired');

  // Losing this race means another request already spent the token. That is
  // indistinguishable from reuse, so it is treated as reuse.
  const won = await sessionRepository.markRotated(session.id);
  if (!won) {
    await sessionRepository.revokeFamily(session.familyId);
    logger.warn({ userId: session.userId, familyId: session.familyId }, 'refresh race lost; family revoked');
    throw new UnauthorizedError('invalid_refresh_token');
  }

  const user = await userRepository.byId(session.userId);
  if (user === null || user.status !== 'ACTIVE') {
    await sessionRepository.revokeFamily(session.familyId);
    throw new UnauthorizedError('invalid_refresh_token');
  }

  return mintPair(user, session.familyId, ctx);
}

/** Logout. Idempotent: an unknown or already-dead token is not an error. */
export async function revokeByToken(presented: string): Promise<void> {
  const session = await sessionRepository.findByHash(sha256(presented));
  if (session === null) return;
  await sessionRepository.revokeFamily(session.familyId);
}
