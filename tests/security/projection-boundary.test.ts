import { describe, expect, it } from 'vitest';
import { LISTING_SELECT, toListing } from '@modules/catalogue/listing.mapper';
import { CART_PROMPT_SELECT } from '@modules/cart/cart.repository';

/**
 * The half of the paywall the route sweep cannot see.
 *
 * `no-prompt-text-leak.test.ts` proves nothing reaches the wire. This proves
 * something stronger and separate: the column is never **loaded** on a listing
 * path at all. A value that was never selected cannot leak through a logging
 * middleware, an error serialiser, a debugger, a heap dump, or a future
 * careless spread — none of which the route sweep would catch, because none of
 * them are a route.
 *
 * Both defences are needed, and this file exists because we found out they are
 * genuinely independent: adding `promptText` back to `LISTING_SELECT` does
 * *not* fail the route sweep, since `toListing` builds its result field by
 * field rather than spreading. That is a good thing — two defences, not one —
 * but it means the sweep alone would let the first one rot silently.
 */
describe('the projection boundary', () => {
  it('never selects promptText on a listing path', () => {
    expect(Object.keys(LISTING_SELECT)).not.toContain('promptText');
  });

  it('never selects promptText on a cart path', () => {
    expect(Object.keys(CART_PROMPT_SELECT)).not.toContain('promptText');
  });

  it('does not copy unknown columns into a listing', () => {
    // Simulates a future change that widens the select without widening the
    // mapper: the extra column must be dropped, not carried through.
    const row = {
      id: 'p1',
      title: 'A title',
      access: 'PAID' as const,
      priceMinor: 54900,
      currency: 'INR' as const,
      outputType: 'IMAGE' as const,
      aspect: 'R3_4' as const,
      model: 'Midjourney v6',
      tokens: 212,
      previewText: 'A teaser…',
      posterUrl: null,
      publishedAt: new Date(),
      category: { name: 'Nature' },
      creator: { name: 'Iris Kwan' },
      promptText: 'THE ENTIRE PRODUCT',
    };

    const listing = toListing(row);

    expect(JSON.stringify(listing)).not.toContain('THE ENTIRE PRODUCT');
    expect(listing).not.toHaveProperty('promptText');
  });
});
