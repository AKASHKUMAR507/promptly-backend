import type { NextFunction, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '@config/env';
import { ForbiddenError, UnauthorizedError } from '@platform/errors/app-error';
import { requestContext } from '@platform/http/request-context';

/**
 * The access-token claims.
 *
 * Deliberately minimal: subject, session, role. No email, no name, and above
 * all no entitlements. Ownership is a database read on every request
 * (SRS FR-6.3) — a token claim could not be revoked, so a refund or a
 * suspension would take fifteen minutes to take effect, which for the paywall
 * is fifteen minutes too long.
 */
export interface AccessTokenClaims {
  sub: string;
  sid: string;
  role: 'BUYER' | 'ADMIN' | 'SUPPORT';
}

export interface AuthenticatedUser {
  id: string;
  sessionId: string;
  role: AccessTokenClaims['role'];
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthenticatedUser;
  }
}

function readBearer(req: Request): string | null {
  const header = req.header('Authorization');
  if (header === undefined) return null;
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || token === undefined || token === '') return null;
  return token;
}

function verify(token: string): AuthenticatedUser {
  const claims = jwt.verify(token, env.JWT_PUBLIC_KEY, {
    algorithms: ['RS256'],
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    // Hosts drift. A minute of leeway avoids rejecting a token that is valid
    // everywhere except against this machine's clock.
    clockTolerance: 60,
  }) as AccessTokenClaims;

  return { id: claims.sub, sessionId: claims.sid, role: claims.role };
}

/**
 * Required authentication. A 401 from here is the shape the frontend's
 * interceptor classifies as `unauthorized`, which triggers exactly one refresh
 * attempt and one replay (SRS FR-4.22).
 */
export const authenticate: RequestHandler = (req: Request, _res: Response, next: NextFunction) => {
  const token = readBearer(req);
  if (token === null) {
    next(new UnauthorizedError('unauthenticated'));
    return;
  }

  try {
    req.user = verify(token);
    requestContext.setUserId(req.user.id);
    next();
  } catch {
    // Expired, malformed, wrong issuer, wrong signature — all one answer. A
    // caller learns only that this token does not work.
    next(new UnauthorizedError('unauthenticated'));
  }
};

/**
 * Optional authentication, for endpoints that serve guests and buyers alike.
 *
 * An invalid token is treated as no token rather than as an error: the gallery
 * must not start failing for someone whose access token expired while they were
 * reading (SRS FR-1.1).
 */
export const optionalAuth: RequestHandler = (req: Request, _res: Response, next: NextFunction) => {
  const token = readBearer(req);
  if (token === null) {
    next();
    return;
  }

  try {
    req.user = verify(token);
    requestContext.setUserId(req.user.id);
  } catch {
    // Deliberately ignored.
  }
  next();
};

export function requireRole(...roles: AccessTokenClaims['role'][]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      next(new UnauthorizedError('unauthenticated'));
      return;
    }
    if (!roles.includes(req.user.role)) {
      next(new ForbiddenError('forbidden'));
      return;
    }
    next();
  };
}
