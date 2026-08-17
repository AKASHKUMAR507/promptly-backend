import { Router } from 'express';
import { features } from '@config/env';
import { asyncHandler } from '@platform/http/async-handler';
import { databaseHealthy } from '@platform/db/prisma';
import { redisHealthy } from '@platform/cache/redis';
import { gatewayRegistry } from '@modules/payments/gateways/gateway.registry';

export const healthRouter: Router = Router();

const startedAt = Date.now();

/** Liveness: is the process up? Never touches a dependency, so a slow database
 *  cannot cause the orchestrator to kill an otherwise healthy task. */
healthRouter.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    version: process.env['npm_package_version'] ?? '0.1.0',
    uptime: Math.floor((Date.now() - startedAt) / 1000),
  });
});

/** Readiness: can this task actually serve traffic? */
healthRouter.get(
  '/health/ready',
  asyncHandler(async (_req, res) => {
    const [database, cache] = await Promise.all([databaseHealthy(), redisHealthy()]);
    const ready = database && cache;

    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      checks: {
        database: database ? 'ok' : 'failed',
        redis: cache ? 'ok' : 'failed',
      },
    });
  }),
);

/**
 * Which optional capabilities this deployment actually has.
 *
 * The question this answers is "I put a key in `.env` and restarted — did it
 * take?", which otherwise has no answer short of attempting a payment. Every
 * value is a boolean or a gateway id; no secret, no key prefix, and nothing
 * that is not already inferable from which payment methods the checkout offers.
 */
healthRouter.get('/health/features', (_req, res) => {
  res.json({
    gateways: gatewayRegistry.ids(),
    googleSignIn: features.googleSignIn,
    receiptArchive: features.receiptArchive,
    email: features.email,
    sms: features.sms,
  });
});
