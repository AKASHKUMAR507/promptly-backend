import { ASPECT_TO_WIRE } from '@domain/catalogue';
import type { Currency, Money } from '@domain/money';
import { ConflictError, NotFoundError, UnprocessableError } from '@platform/errors/app-error';
import * as cartRepository from './cart.repository';
import type { CartWithItems } from './cart.repository';

/** Fifty lines is far past any real purchase and well short of a denial of service. */
export const CART_LINE_LIMIT = 50;

export interface CartLineView {
  promptId: string;
  title: string;
  /** What the line cost when it was added. Shown, never charged. */
  price: Money;
  /** What it costs now. This is the figure every total is built from. */
  currentPrice: Money;
  aspect: string;
  posterUrl: string | null;
  repriced: boolean;
  addedAt: string;
}

export interface CartView {
  id: string;
  lines: CartLineView[];
  subtotal: Money;
  tax: Money;
  total: Money;
  currency: Currency;
  itemCount: number;
}

/**
 * Projects a cart for the wire.
 *
 * Totals are computed from `currentPrice` — the catalogue price read a moment
 * ago — and never from the stored snapshot (SRS FR-3.9). The snapshot survives
 * only so the line can be flagged `repriced`, which is a display concern. A
 * stale price is never charged, and checkout re-reads them a third time anyway.
 */
export function toCartView(cart: CartWithItems): CartView {
  const lines: CartLineView[] = cart.items.map((item) => {
    const currency = item.prompt.currency;
    return {
      promptId: item.promptId,
      title: item.prompt.title,
      price: { amountMinor: item.unitPriceMinor, currency },
      currentPrice: { amountMinor: item.prompt.priceMinor, currency },
      aspect: ASPECT_TO_WIRE[item.prompt.aspect],
      posterUrl: item.prompt.posterUrl,
      repriced: item.unitPriceMinor !== item.prompt.priceMinor,
      addedAt: item.addedAt.toISOString(),
    };
  });

  const currency = (lines[0]?.currentPrice.currency ?? cart.currency);
  const subtotalMinor = lines.reduce((sum, line) => sum + line.currentPrice.amountMinor, 0);
  const taxMinor = 0; // Phase 1 sells to Indian buyers at a tax-inclusive price.

  return {
    id: cart.id,
    lines,
    subtotal: { amountMinor: subtotalMinor, currency },
    tax: { amountMinor: taxMinor, currency },
    total: { amountMinor: subtotalMinor + taxMinor, currency },
    currency,
    itemCount: lines.length,
  };
}

/**
 * Adds a line.
 *
 * `userId` is optional because the cart works for guests — this is the last
 * step before the login wall, and requiring an account here is the largest
 * source of checkout abandonment there is. The already-owned check is simply
 * skipped for a guest: they have no entitlements to collide with, and checkout
 * drops owned lines again once they do sign in.
 */
export async function addItem(
  cartId: string,
  promptId: string,
  userId: string | undefined,
): Promise<CartView> {
  const prompt = await cartRepository.promptForCart(promptId);
  if (prompt === null || prompt.status !== 'PUBLISHED') {
    throw new NotFoundError('prompt_not_found');
  }

  // A free prompt cannot be sold, so it cannot be carried to a checkout. Left
  // to itself the cart would build an order line worth nothing, and a cart of
  // nothing but free lines would build a zero-total order that no gateway will
  // accept — a failure discovered three screens later, at the payment. Refused
  // here instead, where the buyer is still looking at the thing they clicked.
  if (prompt.access === 'FREE') {
    throw new UnprocessableError('prompt_is_free', {
      userMessage: 'That prompt is free — open it and copy the text.',
    });
  }

  if (userId !== undefined && (await cartRepository.ownsPrompt(userId, promptId))) {
    throw new ConflictError('already_owned', {
      userMessage: 'That prompt is already in your library.',
    });
  }

  const count = await cartRepository.countItems(cartId);
  if (count >= CART_LINE_LIMIT) {
    throw new UnprocessableError('cart_limit_exceeded', {
      userMessage: `A cart holds at most ${CART_LINE_LIMIT} prompts.`,
    });
  }

  await cartRepository.addItem(cartId, promptId, prompt.priceMinor);
  return toCartView(await cartRepository.reload(cartId));
}

export async function removeItem(cartId: string, promptId: string): Promise<CartView> {
  await cartRepository.removeItem(cartId, promptId);
  return toCartView(await cartRepository.reload(cartId));
}

export async function clearCart(cartId: string): Promise<CartView> {
  await cartRepository.clear(cartId);
  return toCartView(await cartRepository.reload(cartId));
}
