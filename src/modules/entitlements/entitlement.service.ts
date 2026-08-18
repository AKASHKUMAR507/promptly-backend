import type { UnlockedPrompt } from '@domain/catalogue';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '@platform/errors/app-error';
import { prisma } from '@platform/db/prisma';
import { logger } from '@platform/logging/logger';

/**
 * The only function in the system that reads `promptText` for a caller.
 *
 * Everything else about this product — the projection boundary in
 * `LISTING_SELECT`, the `Listing` type with no such member, the log redaction
 * list, the security sweep over the route table — exists so that this is true
 * and stays true. The paywall is not a middleware or a flag; it is the fact
 * that exactly one query in the codebase selects the column, and that it runs
 * only after this function has decided the caller may have it.
 *
 * Two kinds of prompt reach it:
 *
 * - **FREE** — released to anyone who asks, signed in or not. There is nothing
 *   to check because there is nothing to buy. The prompt still has to exist and
 *   be published; a draft is not free, it is unfinished.
 * - **PAID** — released only to a signed-in buyer holding an Entitlement, read
 *   fresh on every single call. There is no cache in front of it, no token
 *   claim that substitutes for it and no admin override: a cached grant
 *   survives a refund, and a token claim cannot be revoked for fifteen minutes.
 *
 * Note the order. The access key is read first, from a query that does not
 * mention `promptText`; the column is only selected once the caller has already
 * been allowed. A row that was never loaded cannot leak through a logging
 * middleware or an error serialiser.
 */
export async function releasePromptText(
  userId: string | undefined,
  promptId: string,
): Promise<UnlockedPrompt> {
  const prompt = await prisma.prompt.findFirst({
    where: { id: promptId, status: 'PUBLISHED' },
    select: { id: true, access: true },
  });

  // Unknown and unpublished stay indistinguishable here, exactly as they are in
  // the catalogue: a different answer would confirm the row exists.
  if (prompt === null) throw new NotFoundError('prompt_not_found');

  if (prompt.access === 'PAID') {
    if (userId === undefined) {
      logger.info({ promptId, outcome: 'denied', reason: 'anonymous' }, 'entitlement check');
      throw new UnauthorizedError('unauthenticated', {
        userMessage: 'Sign in to read a prompt you have bought.',
      });
    }

    const entitlement = await prisma.entitlement.findUnique({
      where: { userId_promptId: { userId, promptId } },
      select: { id: true },
    });

    if (entitlement === null) {
      // Logged as an outcome, with no fragment of anything (SRS FR-6.13).
      logger.info({ userId, promptId, outcome: 'denied', reason: 'not_entitled' }, 'entitlement check');
      // 403, not 404: the prompt plainly exists — they were just looking at it.
      // The message carries no part of the text, and neither does any log line.
      throw new ForbiddenError('not_entitled', {
        userMessage: 'Buy this prompt to read it.',
      });
    }
  }

  const released = await prisma.prompt.findUnique({
    where: { id: promptId },
    select: { id: true, promptText: true },
  });
  if (released === null) throw new NotFoundError('prompt_not_found');

  logger.info(
    { userId: userId ?? null, promptId, access: prompt.access, outcome: 'granted' },
    'entitlement check',
  );
  return { id: released.id, promptText: released.promptText };
}

export async function hasEntitlement(userId: string, promptId: string): Promise<boolean> {
  const row = await prisma.entitlement.findUnique({
    where: { userId_promptId: { userId, promptId } },
    select: { id: true },
  });
  return row !== null;
}
