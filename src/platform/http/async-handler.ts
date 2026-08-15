import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Forwards a rejected promise to Express's error pipeline.
 *
 * Express 4 does not await handlers, so an async handler that throws produces
 * an unhandled rejection and a request that hangs until it times out. Every
 * async route in this service is wrapped, which is why `errorHandler` can be
 * the single place an error becomes a response.
 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
