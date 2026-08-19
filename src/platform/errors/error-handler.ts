import type { ErrorRequestHandler, RequestHandler } from 'express';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { requestContext } from '@platform/http/request-context';
import { logger } from '@platform/logging/logger';
import { AppError, RateLimitError } from './app-error';

/**
 * The only place in the service where an error becomes a response.
 *
 * Services throw typed errors and know nothing about HTTP; this converts them
 * once. Nothing internal — no stack, no SQL, no provider payload — ever reaches
 * a response body. It goes to the log, keyed by the request id the caller also
 * receives, so a support ticket quoting one id can be traced end to end.
 */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  const requestId = requestContext.requestId();

  if (err instanceof AppError) {
    const level = err.status >= 500 ? 'error' : 'warn';
    logger[level]({ requestId, code: err.code, status: err.status, err }, err.message);

    if (err instanceof RateLimitError) {
      res.set('Retry-After', String(err.retryAfterSeconds));
    }

    res.status(err.status).json({
      error: {
        code: err.code,
        message: err.userMessage,
        requestId,
        ...(err.details === undefined ? {} : { details: err.details }),
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    logger.warn({ requestId, issues: err.issues }, 'request failed validation');
    res.status(400).json({
      error: {
        code: 'validation_failed',
        message: 'Some fields are invalid.',
        requestId,
        details: err.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
    return;
  }

  // A malformed or oversized body is the caller's mistake, not ours. Without
  // this, body-parser's SyntaxError falls through to the 500 below and a typo
  // in a curl command is reported as a server fault.
  if (err instanceof SyntaxError && 'body' in err) {
    logger.warn({ requestId }, 'request body could not be parsed');
    res.status(400).json({
      error: { code: 'invalid_json', message: 'That request body is not valid JSON.', requestId },
    });
    return;
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // P2002 unique violation, P2025 record not found. These usually mean a race
    // the application already guards; surfacing them as 409/404 keeps the client
    // contract honest without leaking the constraint name.
    if (err.code === 'P2002') {
      logger.warn({ requestId, target: err.meta?.['target'] }, 'unique constraint violated');
      res.status(409).json({
        error: { code: 'conflict', message: 'That already exists.', requestId },
      });
      return;
    }
    if (err.code === 'P2025') {
      res.status(404).json({
        error: { code: 'not_found', message: 'We could not find that.', requestId },
      });
      return;
    }
  }

  logger.error({ requestId, err }, 'unhandled error');
  res.status(500).json({
    error: {
      code: 'internal_error',
      message: 'Something went wrong on our side.',
      requestId,
    },
  });
};

/** Anything that reached the router without matching a route. */
export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({
    error: {
      code: 'not_found',
      message: 'We could not find that.',
      requestId: requestContext.requestId(),
    },
  });
};
