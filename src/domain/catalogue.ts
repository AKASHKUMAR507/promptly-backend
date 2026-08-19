import { z } from 'zod';
import { MoneySchema } from './money';

/**
 * The public projection of a prompt.
 *
 * Note what is absent: there is no `promptText` member, at any nesting depth.
 * That absence is load-bearing — it makes a future `...row` spread in a mapper
 * a compile error rather than a leak, and it is the type-level half of the
 * defence described in HLD.md §7.1.
 */
export const ListingSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  category: z.string().min(1),
  /**
   * Whether this prompt is sold or given away.
   *
   * Public on purpose: the gallery renders a different card and a different
   * call to action for each, and the client must be able to tell them apart
   * without asking a second endpoint. It reveals nothing — the text itself
   * still comes only from the release path.
   */
  access: z.enum(['free', 'paid']),
  /** Zero for every free prompt; the constraint on the table guarantees it. */
  price: MoneySchema,
  creator: z.string().min(1),
  outputType: z.enum(['image', 'video', 'gif']),
  aspect: z.enum(['3/4', '1/1', '4/3', '2/3', '16/9', '9/16']),
  model: z.string().min(1),
  tokens: z.number().int().positive(),
  /** Server-truncated teaser. Never the full prompt. */
  previewText: z.string(),
});
export type Listing = z.infer<typeof ListingSchema>;

/** Only ever produced by the entitlement-guarded release path. */
export const UnlockedPromptSchema = z.object({
  id: z.string().min(1),
  promptText: z.string().min(1),
});
export type UnlockedPrompt = z.infer<typeof UnlockedPromptSchema>;

export type WireAspect = Listing['aspect'];
export type WireOutputType = Listing['outputType'];

export type WireAccess = Listing['access'];

export type DbAccess = 'FREE' | 'PAID';

export type DbAspect = 'R3_4' | 'R1_1' | 'R4_3' | 'R2_3' | 'R16_9' | 'R9_16';
export type DbOutputType = 'IMAGE' | 'VIDEO' | 'GIF';

export const ASPECT_TO_WIRE: Record<DbAspect, WireAspect> = {
  R3_4: '3/4',
  R1_1: '1/1',
  R4_3: '4/3',
  R2_3: '2/3',
  R16_9: '16/9',
  R9_16: '9/16',
};

export const ASPECT_TO_DB: Record<WireAspect, DbAspect> = {
  '3/4': 'R3_4',
  '1/1': 'R1_1',
  '4/3': 'R4_3',
  '2/3': 'R2_3',
  '16/9': 'R16_9',
  '9/16': 'R9_16',
};

export const ACCESS_TO_WIRE: Record<DbAccess, WireAccess> = {
  FREE: 'free',
  PAID: 'paid',
};

export const ACCESS_TO_DB: Record<WireAccess, DbAccess> = {
  free: 'FREE',
  paid: 'PAID',
};

export const OUTPUT_TO_WIRE: Record<DbOutputType, WireOutputType> = {
  IMAGE: 'image',
  VIDEO: 'video',
  GIF: 'gif',
};

export const OUTPUT_TO_DB: Record<WireOutputType, DbOutputType> = {
  image: 'IMAGE',
  video: 'VIDEO',
  gif: 'GIF',
};

/**
 * The ten categories the frontend's `CATEGORIES` constant enumerates.
 *
 * Its `PromptSchema` parses `category` with `z.enum(CATEGORIES)`, so a listing
 * carrying anything else fails validation in the client and blanks the gallery.
 * This list is a contract, not a convenience.
 */
export const CATEGORY_NAMES = [
  'Nature',
  'Professional',
  'House',
  'Person',
  'Animal',
  'Abstract',
  'Food',
  'Architecture',
  'Product',
  'Fantasy',
] as const;

export const CategoryNameSchema = z.enum(CATEGORY_NAMES);
export type CategoryName = z.infer<typeof CategoryNameSchema>;
