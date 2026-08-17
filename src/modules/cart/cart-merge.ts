import { withTransaction } from '@platform/db/transaction';
import { logger } from '@platform/logging/logger';

/**
 * Carries a guest's cart into their new account.
 *
 * Called after every successful login and signup. Two properties matter:
 *
 * 1. **Prices are re-read from the catalogue**, never trusted from the guest
 *    row. A guest cart is a cookie away from being attacker-controlled, and the
 *    snapshot on it must not be able to set what anyone is charged.
 * 2. **It is best-effort** (SRS FR-3.17). Losing a cart line costs the buyer
 *    seconds; failing their login costs the sale. Every failure is logged and
 *    swallowed, and the caller's login proceeds regardless.
 */
export async function mergeGuestCart(userId: string, guestToken: string | undefined): Promise<void> {
  if (guestToken === undefined || guestToken === '') return;

  try {
    await withTransaction(async (tx) => {
      const guest = await tx.cart.findUnique({
        where: { guestToken },
        include: { items: true },
      });
      if (guest === null) return;

      if (guest.items.length > 0) {
        const userCart =
          (await tx.cart.findUnique({ where: { userId } })) ??
          (await tx.cart.create({ data: { userId } }));

        const owned = new Set(
          (
            await tx.entitlement.findMany({ where: { userId }, select: { promptId: true } })
          ).map((e) => e.promptId),
        );

        const prompts = await tx.prompt.findMany({
          where: { id: { in: guest.items.map((i) => i.promptId) }, status: 'PUBLISHED' },
          select: { id: true, priceMinor: true },
        });

        for (const prompt of prompts) {
          if (owned.has(prompt.id)) continue; // already bought it
          await tx.cartItem.upsert({
            where: { cartId_promptId: { cartId: userCart.id, promptId: prompt.id } },
            create: {
              cartId: userCart.id,
              promptId: prompt.id,
              unitPriceMinor: prompt.priceMinor, // re-read, never taken from the guest row
            },
            update: { unitPriceMinor: prompt.priceMinor },
          });
        }
      }

      await tx.cart.delete({ where: { id: guest.id } });
    });
  } catch (cause) {
    logger.error({ userId, err: cause }, 'guest cart merge failed; login proceeds');
  }
}
