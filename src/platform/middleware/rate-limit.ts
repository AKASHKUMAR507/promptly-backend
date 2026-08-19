import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { RateLimitError } from '@platform/errors/app-error';
import { redis } from '@platform/cache/redis';
import { logger } from '@platform/logging/logger';

/**
 * Redis-backed fixed-window rate limiting.
 *
 * Shared rather than in-process, because the service scales horizontally and a
 * per-container counter would multiply every limit by the task count.
 *
 * **Redis being down must not stop a payment.** A limiter that fails closed
 * turns a cache outage into a checkout outage, so a Redis error here is logged
 * and the request proceeds (SRS NFR-2.4). The limits exist to blunt abuse, not
 * to gate correctness.
 */
export interface RateLimitOptions {
  /** What to count per: the caller's IP, or the authenticated user. */
  key: 'ip' | 'user';
  /** Requests permitted per window. */
  points: number;
  /** Window length in seconds. */
  duration: number;
  /** Distinguishes limiters that would otherwise share a key. */
  name: string;
}

function subjectFor(req: Request, key: RateLimitOptions['key']): string {
  if (key === 'user') return req.user?.id ?? req.ip ?? 'anonymous';
  return req.ip ?? 'unknown';
}

export function rateLimit(options: RateLimitOptions): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const redisKey = `rl:${options.name}:${subjectFor(req, options.key)}`;

    void (async () => {
      try {
        const count = await redis.incr(redisKey);
        if (count === 1) await redis.expire(redisKey, options.duration);

        const ttl = count === 1 ? options.duration : await redis.ttl(redisKey);
        const remaining = Math.max(0, options.points - count);

        res.setHeader('X-RateLimit-Limit', String(options.points));
        res.setHeader('X-RateLimit-Remaining', String(remaining));
        res.setHeader('X-RateLimit-Reset', String(Math.max(ttl, 0)));

        if (count > options.points) {
          next(new RateLimitError(Math.max(ttl, 1)));
          return;
        }
        next();
      } catch (cause) {
        logger.warn({ cause, limiter: options.name }, 'rate limiter unavailable; allowing request');
        next();
      }
    })();
  };
}

/**
 * A limiter keyed by something other than the caller — a login identifier, a
 * phone number — so an attacker cannot spread attempts across IPs.
 */
export function rateLimitBy(
  options: Omit<RateLimitOptions, 'key'> & { subject: (req: Request) => string },
): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const redisKey = `rl:${options.name}:${options.subject(req)}`;

    void (async () => {
      try {
        const count = await redis.incr(redisKey);
        if (count === 1) await redis.expire(redisKey, options.duration);
        if (count > options.points) {
          const ttl = await redis.ttl(redisKey);
          next(new RateLimitError(Math.max(ttl, 1)));
          return;
        }
        next();
      } catch (cause) {
        logger.warn({ cause, limiter: options.name }, 'rate limiter unavailable; allowing request');
        next();
      }
    })();
  };
}
