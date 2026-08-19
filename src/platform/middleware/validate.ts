import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodTypeAny } from 'zod';

/**
 * Zod at the boundary.
 *
 * Every request is parsed before it reaches a service, so a service can trust
 * its arguments completely. Parsed output replaces the raw input, which is what
 * strips unknown fields (SRS FR-8.7): an extra key in a body is dropped rather
 * than rejected, but it can never reach business logic.
 *
 * A ZodError thrown here is converted once, by `errorHandler`, into the 400
 * shape documented in API.md §1.4 with field paths in `details`.
 */
export interface ValidationSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

export function validate(schemas: ValidationSchemas): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (schemas.params) {
        req.params = schemas.params.parse(req.params) as Request['params'];
      }
      if (schemas.query) {
        // Redefined rather than assigned: newer Express versions expose `query`
        // as a getter, and a plain assignment is silently dropped there.
        Object.defineProperty(req, 'query', {
          value: schemas.query.parse(req.query) as unknown,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      }
      if (schemas.body) {
        req.body = schemas.body.parse(req.body) as unknown;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
