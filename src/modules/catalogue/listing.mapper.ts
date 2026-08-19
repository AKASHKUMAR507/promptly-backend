import {
  ACCESS_TO_WIRE,
  ASPECT_TO_WIRE,
  OUTPUT_TO_WIRE,
  type DbAccess,
  type DbAspect,
  type DbOutputType,
  type Listing,
} from '@domain/catalogue';
import type { Currency } from '@domain/money';

/**
 * The projection boundary — the single place a Prompt becomes public.
 *
 * `promptText` is absent from LISTING_SELECT, so it is never loaded into memory
 * on any listing path. This is a query-shape guarantee rather than a
 * delete-after-fetch: a value that was never selected cannot leak through a
 * logging middleware, an error serialiser, or a future careless spread.
 *
 * The `Listing` type has no such member either, so adding one back would be a
 * compile error rather than a silent disclosure. Both halves matter; keep both.
 */
export const LISTING_SELECT = {
  id: true,
  title: true,
  access: true,
  priceMinor: true,
  currency: true,
  outputType: true,
  aspect: true,
  model: true,
  tokens: true,
  previewText: true,
  posterUrl: true,
  publishedAt: true,
  category: { select: { name: true } },
  creator: { select: { name: true } },
} as const;

export interface PromptListingRow {
  id: string;
  title: string;
  access: DbAccess;
  priceMinor: number;
  currency: Currency;
  outputType: DbOutputType;
  aspect: DbAspect;
  model: string;
  tokens: number;
  previewText: string;
  posterUrl: string | null;
  publishedAt: Date | null;
  category: { name: string };
  creator: { name: string };
}

export function toListing(row: PromptListingRow): Listing {
  return {
    id: row.id,
    title: row.title,
    category: row.category.name,
    access: ACCESS_TO_WIRE[row.access],
    price: { amountMinor: row.priceMinor, currency: row.currency },
    creator: row.creator.name,
    outputType: OUTPUT_TO_WIRE[row.outputType],
    aspect: ASPECT_TO_WIRE[row.aspect],
    model: row.model,
    tokens: row.tokens,
    previewText: row.previewText,
  };
}
