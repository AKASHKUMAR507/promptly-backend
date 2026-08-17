import type { UnlockedPrompt } from '@domain/catalogue';
import { ForbiddenError, NotFoundError } from '@platform/errors/app-error';
import { prisma } from '@platform/db/prisma';
import { logger } from '@platform/logging/logger';

/**
 * The only function in the system that reads `promptText` for a caller.
 *
 * Everything else about this product — the projection boundary in
 * `LISTING_SELECT`, the `Listing` type with no such member, the log redaction
 * list, the security sweep over the route table — exists so that this is true
 * and stays true. The paywall is not a middleware or a flag; it is the fact
 * that exactly one query in the codebase selects the column, and it reads an
 * entitlement row first.
 *
 * There is no cache in front of this. No token claim substitutes for it. There
 * is no admin override. Every call is an indexed read of one row (SRS FR-6.3),
 * which is cheap enough that none of those shortcuts would buy anything worth
 * the hole it opens: a cached grant survives a refund, and a token claim cannot
 * be revoked for fifteen minutes.
 */
export async function releasePromptText(
  userId: string,
  promptId: string,
): Promise<UnlockedPrompt> {
  const entitlement = await prisma.entitlement.findUnique({
    where: { userId_promptId: { userId, promptId } },
    select: { id: true },
  });

  if (entitlement === null) {
    // Logged as an outcome, with no fragment of anything (SRS FR-6.13).
    logger.info({ userId, promptId, outcome: 'denied' }, 'entitlement check');
    // 403, not 404: the prompt plainly exists — they were just looking at it.
    // The message carries no part of the text, and neither does any log line.
    throw new ForbiddenError('not_entitled', {
      userMessage: 'Buy this prompt to read it.',
    });
  }

  const prompt = await prisma.prompt.findUnique({
    where: { id: promptId },
    select: { id: true, promptText: true },
  });
  if (prompt === null) throw new NotFoundError('prompt_not_found');

  logger.info({ userId, promptId, outcome: 'granted' }, 'entitlement check');
  return { id: prompt.id, promptText: prompt.promptText };
}

export async function hasEntitlement(userId: string, promptId: string): Promise<boolean> {
  const row = await prisma.entitlement.findUnique({
    where: { userId_promptId: { userId, promptId } },
    select: { id: true },
  });
  return row !== null;
}
