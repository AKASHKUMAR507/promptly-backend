import { createHash } from 'node:crypto';
import { Router } from 'express';
import { asyncHandler } from '@platform/http/async-handler';
import { optionalAuth } from '@platform/middleware/authenticate';
import { rateLimit } from '@platform/middleware/rate-limit';
import { validate } from '@platform/middleware/validate';
import { ListPromptsQuerySchema, PromptIdParamSchema, type ListPromptsQuery } from './catalogue.schemas';
import * as catalogueService from './catalogue.service';

export const catalogueRouter: Router = Router();

/**
 * A strong ETag over the response body.
 *
 * The gallery is the highest-traffic surface in the product and its content
 * changes rarely, so most repeat traffic should end at a 304 rather than a
 * re-serialisation (SRS FR-1.19).
 */
function etagFor(body: unknown): string {
  return `"${createHash('sha1').update(JSON.stringify(body)).digest('base64')}"`;
}

const publicCatalogueLimit = rateLimit({ name: 'catalogue', key: 'ip', points: 120, duration: 60 });

/** GET /prompts — public gallery. No authentication anywhere on this path. */
catalogueRouter.get(
  '/prompts',
  publicCatalogueLimit,
  optionalAuth,
  validate({ query: ListPromptsQuerySchema }),
  asyncHandler(async (req, res) => {
    const query = req.query as unknown as ListPromptsQuery;
    const page = await catalogueService.listPrompts(query);

    const etag = etagFor(page);
    res.set('Cache-Control', 'public, max-age=60');
    res.set('ETag', etag);

    if (req.header('If-None-Match') === etag) {
      res.status(304).end();
      return;
    }

    res.json(page);
  }),
);

catalogueRouter.get(
  '/categories',
  publicCatalogueLimit,
  asyncHandler(async (_req, res) => {
    const items = await catalogueService.listCategories();
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ items });
  }),
);

catalogueRouter.get(
  '/creators',
  publicCatalogueLimit,
  asyncHandler(async (_req, res) => {
    const items = await catalogueService.listCreators();
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ items });
  }),
);

/**
 * GET /prompts/:id — public detail.
 *
 * Registered after /categories and /creators so those literal paths are not
 * captured by the :id parameter.
 */
catalogueRouter.get(
  '/prompts/:id',
  publicCatalogueLimit,
  optionalAuth,
  validate({ params: PromptIdParamSchema }),
  asyncHandler(async (req, res) => {
    const detail = await catalogueService.getPrompt(req.params['id'] as string, req.user?.id);

    // `owned` is per-viewer, so this response must not be cached by a shared
    // cache — two buyers would otherwise see each other's ownership flag.
    res.set('Cache-Control', req.user ? 'private, max-age=0' : 'public, max-age=60');
    res.json(detail);
  }),
);
