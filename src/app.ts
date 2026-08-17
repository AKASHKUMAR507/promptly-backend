import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { env } from '@config/env';
import { errorHandler, notFoundHandler } from '@platform/errors/error-handler';
import { requestId } from '@platform/middleware/request-id';
import { webhookRouter } from '@modules/payments/webhook.routes';
import { apiRouter } from './routes';

/**
 * Assembles the Express application without listening, so tests can drive it
 * through Supertest with no port and no lifecycle.
 *
 * Middleware order in this function is load-bearing. Read the comments before
 * moving a line.
 */
export function createApp(): Express {
  const app = express();

  // Behind an ALB, so req.ip must come from X-Forwarded-For or every rate limit
  // would be keyed on the load balancer.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGINS,
      credentials: true, // the frontend sends withCredentials for the refresh cookie
      exposedHeaders: ['X-Request-Id'],
    }),
  );
  app.use(compression());
  app.use(cookieParser());
  app.use(requestId);

  // ── Webhooks mount BEFORE the JSON parser ────────────────────────────────
  // Provider signatures are computed over the exact bytes sent. A body that has
  // been parsed and re-serialised will not match, and every webhook would fail
  // verification (SRS FR-5.32, FR-5.34). This is the single most commonly
  // broken line in a payments backend — see the troubleshooting table in
  // PROJECT_STARTUP.md §12.
  app.use(env.API_BASE_PATH, webhookRouter);

  // `strict: false` accepts a top-level JSON primitive. The frontend's HTTP
  // interceptor posts `null` to /auth/refresh — the credential is the cookie —
  // and body-parser's default would reject that as a syntax error, turning
  // every token refresh in the product into a failure (API.md §5.4).
  app.use(express.json({ limit: '100kb', strict: false }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  app.use(env.API_BASE_PATH, apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler); // last, always

  return app;
}
