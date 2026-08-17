import type { Request, RequestHandler, Response } from 'express';
import type { Prisma } from '@prisma/client';
import { ConflictError, ValidationError } from '@platform/errors/app-error';
import { canonicalJson, sha256 } from '@platform/crypto/hash';
import { prisma } from '@platform/db/prisma';
import { isUniqueViolation } from '@platform/db/transaction';
import { asyncHandler } from '@platform/http/async-handler';
import { logger } from '@platform/logging/logger';

/** Twenty-four hours is longer than any client retry policy and short enough to prune. */
const RECORD_TTL_MS = 24 * 3_600_000;

/**
 * Two requests carrying one key must produce one charge (BRL-9).
 *
 * The ordering here is the whole design. The record is written **before** the
 * handler runs and therefore before the provider is called, so a crash
 * mid-flight leaves an `IN_PROGRESS` marker rather than an unrecorded charge —
 * the reconciliation job can find a payment nobody knows the outcome of, but it
 * cannot find money that was moved with no row to show for it.
 *
 * Three cases, all of them deliberate:
 *
 * - same key, same body, finished  → replay the stored response, no provider call
 * - same key, same body, running   → `409 request_in_progress`
 * - same key, different body       → `409 idempotency_key_reuse`
 *
 * The third is the one that matters. Silently serving the first response for a
 * second, different request would charge someone for an order they did not make.
 */
export function idempotent(endpoint: string): RequestHandler {
  return asyncHandler(async (req, res, next) => {
    const key = req.header('Idempotency-Key');
    if (key === undefined || key === '') {
      throw new ValidationError('idempotency_key_required', {
        userMessage: 'This request needs an Idempotency-Key header.',
      });
    }

    const requestHash = sha256(canonicalJson(req.body));

    const existing = await prisma.idempotencyRecord.findUnique({ where: { key } });
    if (existing !== null) {
      if (existing.requestHash !== requestHash) throw new ConflictError('idempotency_key_reuse');
      if (existing.state === 'IN_PROGRESS') throw new ConflictError('request_in_progress');

      logger.info({ key, endpoint }, 'idempotent replay');
      res.status(existing.responseStatus ?? 200).json(existing.responseBody);
      return;
    }

    try {
      await prisma.idempotencyRecord.create({
        data: {
          key,
          ...(req.user === undefined ? {} : { userId: req.user.id }),
          endpoint,
          requestHash,
          state: 'IN_PROGRESS',
          expiresAt: new Date(Date.now() + RECORD_TTL_MS),
        },
      });
    } catch (cause) {
      // Lost the race to an identical request that arrived microseconds ago.
      if (isUniqueViolation(cause)) throw new ConflictError('request_in_progress');
      throw cause;
    }

    captureResponse(res, key);
    next();
  });
}

/**
 * Records the outcome as the response goes out.
 *
 * A 5xx is discarded rather than stored: the client is expected to retry a
 * server error, and a stored 500 would make every retry replay the failure
 * forever with the same key.
 */
function captureResponse(res: Response, key: string): void {
  const originalJson = res.json.bind(res);

  res.json = (body: unknown): Response => {
    const status = res.statusCode;

    void (async () => {
      try {
        if (status >= 500) {
          await prisma.idempotencyRecord.delete({ where: { key } });
          return;
        }
        await prisma.idempotencyRecord.update({
          where: { key },
          data: {
            state: 'COMPLETED',
            responseStatus: status,
            responseBody: body as Prisma.InputJsonValue,
          },
        });
      } catch (cause) {
        // The response has already been sent; there is nothing to tell the
        // caller. Losing the record costs a duplicate provider call on a retry,
        // which the provider's own idempotency key still catches.
        logger.error({ err: cause, key }, 'failed to record idempotent response');
      }
    })();

    return originalJson(body);
  };
}

export async function deleteExpiredIdempotencyRecords(now = new Date()): Promise<number> {
  const result = await prisma.idempotencyRecord.deleteMany({ where: { expiresAt: { lt: now } } });
  return result.count;
}

/** Exported for the payment service, which needs the same canonical hash. */
export function idempotencyKeyOf(req: Request): string {
  return req.header('Idempotency-Key') ?? '';
}
