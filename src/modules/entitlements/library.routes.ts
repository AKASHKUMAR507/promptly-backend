import { Router } from 'express';
import { z } from 'zod';
import { CATEGORY_NAMES } from '@domain/catalogue';
import { asyncHandler } from '@platform/http/async-handler';
import { authenticate } from '@platform/middleware/authenticate';
import { rateLimit } from '@platform/middleware/rate-limit';
import { validate } from '@platform/middleware/validate';
import { toListing } from '@modules/catalogue/listing.mapper';
import { releasePromptText } from './entitlement.service';
import * as libraryRepository from './library.repository';

export const libraryRouter: Router = Router();

const LibraryQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(60).default(24),
  category: z.union([z.enum(CATEGORY_NAMES), z.literal('All')]).optional(),
  query: z.string().trim().min(1).max(120).optional(),
  sort: z.enum(['acquired_desc', 'acquired_asc', 'title_asc']).default('acquired_desc'),
});

libraryRouter.get(
  '/library',
  authenticate,
  validate({ query: LibraryQuerySchema }),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof LibraryQuerySchema>;
    const category = q.category === 'All' ? undefined : q.category;

    const { rows, totalItems } = await libraryRepository.listForUser(
      req.user?.id as string,
      {
        ...(category === undefined ? {} : { category }),
        ...(q.query === undefined ? {} : { query: q.query }),
        sort: q.sort,
      },
      q.page,
      q.pageSize,
    );

    const totalPages = Math.ceil(totalItems / q.pageSize);
    res.set('Cache-Control', 'private, no-store');
    res.json({
      items: rows.map((row) => ({
        ...toListing(row.prompt),
        acquiredAt: row.grantedAt.toISOString(),
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        receiptNumber: row.receiptNumber,
      })),
      page: {
        page: q.page,
        pageSize: q.pageSize,
        totalItems,
        totalPages,
        hasNext: q.page < totalPages,
      },
    });
  }),
);

/**
 * The paywall.
 *
 * The only route in the service that returns prompt text, and the single
 * exception in the security sweep over the route table. Three things guard it:
 *
 * - `authenticate` — a 401 with no token, so anonymous bulk collection is not
 *   even a request that reaches the service.
 * - the rate limit — 60/min/user, which blunts extraction from a session that
 *   has been stolen rather than guessed (SRS FR-6.14).
 * - `releasePromptText` — the entitlement read, on every single call.
 *
 * `private, no-store` because a shared cache holding this would be a paywall
 * with a copy of everything behind it.
 */
libraryRouter.get(
  '/prompts/:id/full',
  authenticate,
  rateLimit({ name: 'prompt-full', key: 'user', points: 60, duration: 60 }),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const unlocked = await releasePromptText(req.user?.id as string, req.params['id'] as string);
    res.set('Cache-Control', 'private, no-store');
    res.json(unlocked);
  }),
);
