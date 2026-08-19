import type { Currency, Money } from '@domain/money';
import type { GatewayId, PaymentMethodType } from '@domain/payment';
import { UnprocessableError } from '@platform/errors/app-error';
import { withTransaction, type Tx } from '@platform/db/transaction';
import { logger } from '@platform/logging/logger';
import { routableMethods } from '@modules/payments/gateways/gateway.registry';
import * as orderRepository from './order.repository';
import type { OrderWithLines } from './order.repository';

/** Thirty minutes. Long enough to fetch a card, short enough that a price cannot drift far. */
const ORDER_TTL_MINUTES = 30;

export interface CheckoutLine {
  promptId: string;
  title: string;
  price: Money;
}

export interface DroppedLine {
  promptId: string;
  /**
   * `now_free` covers a prompt that was paid when it went into the cart and is
   * free by the time it reaches the checkout. The cart refuses to take a free
   * prompt, so this can only arrive through a catalogue edit under a sitting
   * cart — rare, but the alternative is charging for something we now give
   * away, or refusing the whole order over one line.
   */
  reason: 'already_owned' | 'unavailable' | 'now_free';
}

export interface AvailableMethod {
  method: PaymentMethodType;
  gateway: GatewayId;
}

export interface CheckoutSession {
  orderId: string;
  orderNumber: string;
  lines: CheckoutLine[];
  droppedLines: DroppedLine[];
  subtotal: Money;
  tax: Money;
  total: Money;
  currency: Currency;
  availableMethods: AvailableMethod[];
  expiresAt: string;
}

function toSession(order: OrderWithLines, dropped: DroppedLine[]): CheckoutSession {
  const currency = order.currency;
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    lines: order.lines.map((line) => ({
      promptId: line.promptId,
      title: line.titleSnapshot,
      price: { amountMinor: line.unitPriceMinor, currency },
    })),
    droppedLines: dropped,
    subtotal: { amountMinor: order.subtotalMinor, currency },
    tax: { amountMinor: order.taxMinor, currency },
    total: { amountMinor: order.totalMinor, currency },
    currency,
    // Computed from the enabled gateways' capabilities for THIS order's
    // currency, so the picker cannot offer a route the server will refuse.
    availableMethods: routableMethods(currency),
    expiresAt: order.expiresAt.toISOString(),
  };
}

/** Two line sets are the same purchase when they name the same prompts. */
function sameLineSet(order: OrderWithLines, promptIds: string[]): boolean {
  if (order.lines.length !== promptIds.length) return false;
  const existing = new Set(order.lines.map((line) => line.promptId));
  return promptIds.every((id) => existing.has(id));
}

/**
 * Builds the order the payment will be made against.
 *
 * **This function is where BRL-2 lives.** It takes no input but the caller's
 * identity: no lines, no prompt ids, no quantities and above all no amount. The
 * cart is read from the database, and every price is re-read from the catalogue
 * at this moment — not from the cart's stored snapshot, which is a display
 * value, and not from anything the client sent, which is a suggestion.
 *
 * Every later payment endpoint depends on that. A payment quotes an order id;
 * the amount charged is `order.totalMinor`; and this is the only function that
 * ever sets it.
 */
export async function createCheckoutSession(userId: string): Promise<CheckoutSession> {
  return withTransaction(async (tx) => {
    const cart = await tx.cart.findUnique({ where: { userId }, include: { items: true } });
    if (cart === null || cart.items.length === 0) {
      throw new UnprocessableError('cart_empty', { userMessage: 'Your cart is empty.' });
    }

    const cartPromptIds = cart.items.map((item) => item.promptId);

    // Reuse a live session for an unchanged cart rather than piling up orders
    // (SRS FR-5.9). Without this, a buyer who reloads the checkout page three
    // times leaves three orders, two of which will expire unpaid and look like
    // abandoned carts in every report.
    const live = await orderRepository.findLiveForUser(userId, tx);
    if (live !== null && live.status === 'PENDING' && sameLineSet(live, cartPromptIds)) {
      return toSession(live, []);
    }

    const owned = new Set(
      (await tx.entitlement.findMany({ where: { userId }, select: { promptId: true } })).map(
        (entitlement) => entitlement.promptId,
      ),
    );

    // ── Prices come from the catalogue, now. ──────────────────────────────
    const prompts = await tx.prompt.findMany({
      where: { id: { in: cartPromptIds }, status: 'PUBLISHED' },
      select: { id: true, title: true, access: true, priceMinor: true, currency: true },
    });

    const dropped: DroppedLine[] = [];
    const lines = prompts.flatMap((prompt) => {
      if (owned.has(prompt.id)) {
        dropped.push({ promptId: prompt.id, reason: 'already_owned' });
        return [];
      }
      if (prompt.access === 'FREE') {
        dropped.push({ promptId: prompt.id, reason: 'now_free' });
        return [];
      }
      return [
        {
          promptId: prompt.id,
          // Snapshotted onto the order, so a later catalogue edit cannot
          // rewrite what a paid order says it was (BRL-15).
          titleSnapshot: prompt.title,
          unitPriceMinor: prompt.priceMinor,
        },
      ];
    });

    for (const id of cartPromptIds) {
      if (!prompts.some((prompt) => prompt.id === id)) {
        dropped.push({ promptId: id, reason: 'unavailable' });
      }
    }

    if (lines.length === 0) {
      // Every line fell away. Say which reason dominates rather than asserting
      // "already owned" over a cart that was actually made free underneath the
      // buyer — a wrong explanation here sends them to the wrong screen.
      const allFree = dropped.every((line) => line.reason === 'now_free');
      throw new UnprocessableError(allFree ? 'nothing_to_pay_for' : 'already_owned', {
        userMessage: allFree
          ? 'Everything in your cart is free now — open each one and copy the text.'
          : 'Everything in your cart is already in your library.',
        details: { droppedLines: dropped },
      });
    }

    const currency = prompts[0]?.currency;
    if (currency === undefined) throw new UnprocessableError('cart_empty');
    if (prompts.some((prompt) => prompt.currency !== currency)) {
      throw new UnprocessableError('mixed_currency_cart', {
        userMessage: 'Your cart mixes currencies. Please check out one currency at a time.',
      });
    }

    const subtotalMinor = lines.reduce((sum, line) => sum + line.unitPriceMinor, 0);
    const taxMinor = 0; // Phase 1: prices are tax-inclusive. The column exists so GST is a rule change.

    const order = await orderRepository.create(tx, {
      orderNumber: await orderRepository.nextOrderNumber(tx),
      userId,
      subtotalMinor,
      taxMinor,
      totalMinor: subtotalMinor + taxMinor,
      currency,
      expiresAt: new Date(Date.now() + ORDER_TTL_MINUTES * 60_000),
      lines,
    });

    logger.info(
      { orderId: order.id, orderNumber: order.orderNumber, totalMinor: order.totalMinor, currency },
      'checkout session created',
    );

    return toSession(order, dropped);
  });
}

export type { Tx };
