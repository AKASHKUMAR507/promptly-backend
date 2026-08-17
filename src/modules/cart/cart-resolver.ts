import type { Request, Response } from 'express';
import { env, isProduction } from '@config/env';
import { randomToken } from '@platform/crypto/hash';
import * as cartRepository from './cart.repository';
import type { CartWithItems } from './cart.repository';

export const GUEST_CART_COOKIE = 'pm_cart';
const GUEST_CART_TTL_DAYS = 30;

const guestCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: 'lax' as const,
  // Omitted unless configured — see the note on COOKIE_DOMAIN in env.ts.
  ...(env.COOKIE_DOMAIN === undefined ? {} : { domain: env.COOKIE_DOMAIN }),
  path: '/',
};

export function readGuestToken(req: Request): string | undefined {
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  return cookies?.[GUEST_CART_COOKIE];
}

export function clearGuestCookie(res: Response): void {
  res.clearCookie(GUEST_CART_COOKIE, guestCookieOptions);
}

/**
 * The one place that decides whose cart this is.
 *
 * A user cart always wins over a `pm_cart` cookie. Without that precedence a
 * stale guest cookie left in a logged-in browser could divert a line into a
 * cart the buyer cannot see — they add a prompt, the cart badge does not move,
 * and the line is charged to nobody.
 *
 * `create: false` is for reads: `GET /cart` for a first-time visitor must not
 * mint a database row and a cookie as a side effect of looking.
 */
export async function resolveCart(
  req: Request,
  res: Response,
  opts: { create: boolean },
): Promise<CartWithItems | null> {
  if (req.user !== undefined) {
    const cart = await cartRepository.findOrCreateForUser(req.user.id);
    // A logged-in browser has no further use for a guest cookie; leaving it
    // would keep a second, invisible cart alive alongside the real one.
    if (readGuestToken(req) !== undefined) clearGuestCookie(res);
    return cart;
  }

  const token = readGuestToken(req);
  if (token !== undefined) {
    const existing = await cartRepository.findByGuestToken(token);
    if (existing !== null) return existing;
  }

  if (!opts.create) return null;

  const guestToken = randomToken(24);
  const cart = await cartRepository.createGuest(
    guestToken,
    new Date(Date.now() + GUEST_CART_TTL_DAYS * 86_400_000),
  );
  res.cookie(GUEST_CART_COOKIE, guestToken, {
    ...guestCookieOptions,
    maxAge: GUEST_CART_TTL_DAYS * 86_400_000,
  });
  return cart;
}

/** The shape `GET /cart` returns before anything has been added. */
export function emptyCartView(): {
  id: null;
  lines: never[];
  subtotal: { amountMinor: 0; currency: 'INR' };
  tax: { amountMinor: 0; currency: 'INR' };
  total: { amountMinor: 0; currency: 'INR' };
  currency: 'INR';
  itemCount: 0;
} {
  return {
    id: null,
    lines: [],
    subtotal: { amountMinor: 0, currency: 'INR' },
    tax: { amountMinor: 0, currency: 'INR' },
    total: { amountMinor: 0, currency: 'INR' },
    currency: 'INR',
    itemCount: 0,
  };
}
