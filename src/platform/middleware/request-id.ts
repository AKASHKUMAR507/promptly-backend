import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { requestContext } from '@platform/http/request-context';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Establishes the request id and the ambient context for everything downstream.
 *
 * The frontend's HTTP client already sends `X-Request-Id` on every request. We
 * honour it when it is well formed so one id spans the browser console, our
 * logs and the provider dashboard — and generate one otherwise, because a
 * caller-supplied value must never be trusted into a log line unvalidated.
 */
export const requestId: RequestHandler = (req, res, next) => {
  const supplied = req.header('X-Request-Id');
  const id = supplied !== undefined && UUID_RE.test(supplied) ? supplied : randomUUID();

  res.setHeader('X-Request-Id', id);

  const cookies = req.cookies as Record<string, string> | undefined;

  requestContext.run(
    {
      requestId: id,
      userId: undefined,
      ip: req.ip,
      userAgent: req.header('User-Agent'),
      guestCartToken: cookies?.['pm_cart'],
    },
    () => {
      next();
    },
  );
};
