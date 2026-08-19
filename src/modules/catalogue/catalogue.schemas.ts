import { z } from 'zod';
import { CATEGORY_NAMES } from '@domain/catalogue';

/**
 * Query contract for the gallery.
 *
 * An unknown value for an enumerated parameter is a 400 with a field path, not
 * a silent default (SRS FR-1.17): a typo in `category` that quietly returned
 * everything would look like a working filter that does nothing.
 */
export const PAGE_SIZE_DEFAULT = 24;
export const PAGE_SIZE_MAX = 60;

export const ListPromptsQuerySchema = z
  .object({
    page: z.coerce.number().int().positive().default(1),
    // Clamped rather than rejected: a client asking for 200 gets 60, because
    // refusing the request would be a worse answer than capping it (FR-1.3).
    pageSize: z.coerce
      .number()
      .int()
      .positive()
      .default(PAGE_SIZE_DEFAULT)
      .transform((v) => Math.min(v, PAGE_SIZE_MAX)),

    // 'All' is accepted because that is the value the frontend's category chips
    // send for the unfiltered case.
    category: z.union([z.enum(CATEGORY_NAMES), z.literal('All')]).optional(),
    query: z.string().trim().min(1).max(120).optional(),
    outputType: z.enum(['image', 'video', 'gif']).optional(),
    model: z.string().trim().min(1).max(80).optional(),
    creator: z.string().trim().min(1).max(80).optional(),

    // Prices are expressed in MINOR units, like every other amount on the wire.
    minPrice: z.coerce.number().int().nonnegative().optional(),
    maxPrice: z.coerce.number().int().nonnegative().optional(),

    sort: z.enum(['relevance', 'newest', 'price_asc', 'price_desc']).optional(),
  })
  .refine((q) => q.minPrice === undefined || q.maxPrice === undefined || q.minPrice <= q.maxPrice, {
    message: 'minPrice must not exceed maxPrice',
    path: ['minPrice'],
  })
  .transform((q) => ({
    ...q,
    category: q.category === 'All' ? undefined : q.category,
    // Relevance is meaningless without a query, and newest is the natural
    // default for a browsing gallery (FR-1.14).
    sort: q.sort ?? (q.query === undefined ? ('newest' as const) : ('relevance' as const)),
  }));

export type ListPromptsQuery = z.infer<typeof ListPromptsQuerySchema>;

export const PromptIdParamSchema = z.object({
  id: z.string().uuid(),
});
