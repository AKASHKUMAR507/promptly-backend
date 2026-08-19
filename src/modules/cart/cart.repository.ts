import type { Cart, CartItem, Prompt } from '@prisma/client';
import { prisma } from '@platform/db/prisma';
import type { Tx } from '@platform/db/transaction';

/**
 * What a cart line needs from the catalogue.
 *
 * Note the shape: title, price, aspect and poster — the things a cart row
 * draws. `promptText` is absent, as it is from every select outside
 * `releasePromptText`. A cart is a list of things you have not bought yet.
 */
export const CART_PROMPT_SELECT = {
  id: true,
  title: true,
  access: true,
  priceMinor: true,
  currency: true,
  aspect: true,
  posterUrl: true,
  status: true,
} as const;

export type CartPromptRow = Pick<
  Prompt,
  'id' | 'title' | 'access' | 'priceMinor' | 'currency' | 'aspect' | 'posterUrl' | 'status'
>;

export type CartWithItems = Cart & { items: (CartItem & { prompt: CartPromptRow })[] };

const WITH_ITEMS = {
  items: {
    orderBy: { addedAt: 'asc' },
    include: { prompt: { select: CART_PROMPT_SELECT } },
  },
} as const;

export async function findOrCreateForUser(userId: string): Promise<CartWithItems> {
  const existing = await prisma.cart.findUnique({ where: { userId }, include: WITH_ITEMS });
  if (existing !== null) return existing;

  // A cart is created on first write, and two tabs can both be that first
  // write. The unique index on user_id settles it; the loser re-reads.
  return prisma.cart
    .create({ data: { userId }, include: WITH_ITEMS })
    .catch(() => prisma.cart.findUniqueOrThrow({ where: { userId }, include: WITH_ITEMS }));
}

export function findByGuestToken(guestToken: string): Promise<CartWithItems | null> {
  return prisma.cart.findUnique({ where: { guestToken }, include: WITH_ITEMS });
}

export function createGuest(guestToken: string, expiresAt: Date): Promise<CartWithItems> {
  return prisma.cart.create({ data: { guestToken, expiresAt }, include: WITH_ITEMS });
}

export function reload(cartId: string): Promise<CartWithItems> {
  return prisma.cart.findUniqueOrThrow({ where: { id: cartId }, include: WITH_ITEMS });
}

export async function addItem(
  cartId: string,
  promptId: string,
  unitPriceMinor: number,
): Promise<void> {
  // The cart is a set (SRS FR-3.5): adding what is already there is a no-op,
  // not a second line and not an error.
  await prisma.cartItem.upsert({
    where: { cartId_promptId: { cartId, promptId } },
    create: { cartId, promptId, unitPriceMinor },
    update: {},
  });
}

export async function removeItem(cartId: string, promptId: string): Promise<void> {
  // deleteMany, not delete: removing a line that is not there is a 200, so
  // there is nothing here to raise P2025 over.
  await prisma.cartItem.deleteMany({ where: { cartId, promptId } });
}

export async function clear(cartId: string): Promise<void> {
  await prisma.cartItem.deleteMany({ where: { cartId } });
}

export function countItems(cartId: string): Promise<number> {
  return prisma.cartItem.count({ where: { cartId } });
}

export function promptForCart(promptId: string): Promise<CartPromptRow | null> {
  return prisma.prompt.findUnique({ where: { id: promptId }, select: CART_PROMPT_SELECT });
}

export async function ownsPrompt(userId: string, promptId: string): Promise<boolean> {
  const row = await prisma.entitlement.findUnique({
    where: { userId_promptId: { userId, promptId } },
    select: { id: true },
  });
  return row !== null;
}

/** Called by settlement, after a purchase, to drop the lines that were bought. */
export async function removePurchasedLines(
  tx: Tx,
  userId: string,
  promptIds: string[],
): Promise<void> {
  await tx.cartItem.deleteMany({
    where: { cart: { userId }, promptId: { in: promptIds } },
  });
}

export async function deleteExpiredGuestCarts(now = new Date()): Promise<number> {
  const result = await prisma.cart.deleteMany({
    where: { userId: null, expiresAt: { lt: now } },
  });
  return result.count;
}
