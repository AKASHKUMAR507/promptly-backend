import type { Currency } from '@domain/money';
import type { DbPaymentStatus, PaymentStatus } from '@domain/payment';
import { fromDbStatus, toDbGateway } from '@domain/payment';
import { NotFoundError } from '@platform/errors/app-error';
import { withTransaction } from '@platform/db/transaction';
import { logger } from '@platform/logging/logger';
import { alerts } from './alerts';
import { assertTransition } from './payment-machine';
import { runPostSettlement } from './post-settlement';

export interface ProviderEvidence {
  amountMinor: number;
  currency: Currency;
  gatewayReference: string;
  raw: unknown;
  source: 'API' | 'POLL' | 'WEBHOOK' | 'RECONCILIATION';
  /** Present for webhook evidence, so a mismatch can mark the right event row. */
  eventId?: string;
}

interface LockedPaymentRow {
  id: string;
  order_id: string;
  user_id: string;
  gateway: string;
  gateway_reference: string;
  status: DbPaymentStatus;
  method_type: string;
  amount_minor: number;
  currency: string;
}

/**
 * Settlement. The heart of the system.
 *
 * Everything that must be true the instant money is confirmed happens in **one
 * transaction**: the payment turns `succeeded`, the order turns `PAID`, an
 * entitlement is granted per line, a receipt number is allocated and a receipt
 * written, the event is appended, and the cart lines are cleared. There is no
 * moment in which the money has moved and the buyer owns nothing
 * (SRS FR-6.7, FR-7.2) — which is the property the whole architecture of this
 * service exists to buy.
 *
 * Three things here are not negotiable:
 *
 * - **The row is locked first.** A webhook and the reconciliation job routinely
 *   arrive together, and two settlements of one payment would mean two receipts
 *   for one purchase.
 * - **A mismatch is recorded and refused.** It does not throw, and it does not
 *   settle. Throwing would make the provider retry a webhook that will never
 *   succeed; settling would mean charging one amount and confirming another.
 * - **The PDF and email happen strictly after the commit.** A slow render must
 *   never roll back a payment.
 *
 * Returns whether this call settled the payment. The caller needs to know:
 * `false` covers both "already settled" and "refused over a mismatch", and a
 * webhook route that assumed success would stamp `PROCESSED` over the
 * `MISMATCHED` verdict recorded a moment earlier — erasing the one signal an
 * operator has that a provider disagreed with us about money.
 */
export async function settlePayment(
  paymentId: string,
  evidence: ProviderEvidence,
): Promise<boolean> {
  const settled = await withTransaction(async (tx) => {
    // `FOR UPDATE` — the concurrency story in one line.
    const rows = await tx.$queryRaw<LockedPaymentRow[]>`
      SELECT id, order_id, user_id, gateway, gateway_reference, status,
             method_type, amount_minor, currency
      FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;

    const payment = rows[0];
    if (payment === undefined) throw new NotFoundError('payment_not_found');

    const current: PaymentStatus = fromDbStatus(payment.status);

    // Already done. A redelivered webhook lands here and changes nothing
    // (SRS FR-5.30).
    if (current === 'succeeded') return false;
    assertTransition(current, 'succeeded');

    // ── The provider must agree with our own record about the money ────────
    if (
      evidence.amountMinor !== payment.amount_minor ||
      evidence.currency !== (payment.currency as Currency)
    ) {
      if (evidence.eventId !== undefined) {
        await tx.webhookEvent.updateMany({
          where: { gateway: toDbGateway(payment.gateway.toLowerCase() as never), eventId: evidence.eventId },
          data: { status: 'MISMATCHED', error: 'amount or currency mismatch', processedAt: new Date() },
        });
      }
      await tx.paymentEvent.create({
        data: {
          paymentId,
          fromStatus: payment.status,
          toStatus: payment.status, // recorded, not moved
          source: evidence.source,
          rawPayload: evidence.raw as never,
        },
      });

      alerts.paymentAmountMismatch({
        paymentId,
        expectedMinor: payment.amount_minor,
        receivedMinor: evidence.amountMinor,
        expectedCurrency: payment.currency,
        receivedCurrency: evidence.currency,
      });
      return false; // recorded, not settled
    }

    const order = await tx.order.findUniqueOrThrow({
      where: { id: payment.order_id },
      include: { lines: true },
    });

    const gatewayReference =
      evidence.gatewayReference === '' ? payment.gateway_reference : evidence.gatewayReference;

    await tx.payment.update({
      where: { id: paymentId },
      data: { status: 'SUCCEEDED', settledAt: new Date(), gatewayReference },
    });
    await tx.paymentEvent.create({
      data: {
        paymentId,
        fromStatus: payment.status,
        toStatus: 'SUCCEEDED',
        source: evidence.source,
        rawPayload: evidence.raw as never,
      },
    });
    await tx.order.update({
      where: { id: order.id },
      data: { status: 'PAID', paidAt: new Date() },
    });

    // ── Ownership. Permanent, and idempotent. ──────────────────────────────
    // The unique constraint on (userId, promptId) is what makes a replayed
    // webhook a no-op rather than a second grant (SRS FR-6.8).
    for (const line of order.lines) {
      await tx.entitlement.upsert({
        where: { userId_promptId: { userId: order.userId, promptId: line.promptId } },
        create: {
          userId: order.userId,
          promptId: line.promptId,
          orderId: order.id,
          paymentId,
        },
        update: {},
      });
    }

    // ── The receipt. One per settled payment (BRL-7). ──────────────────────
    // The `@unique` on `paymentId` makes a second one impossible even if this
    // code were somehow called twice; the sequence makes the number unique even
    // under concurrency.
    const user = await tx.user.findUniqueOrThrow({ where: { id: order.userId } });
    const numbers = await tx.$queryRaw<{ next_receipt_number: string }[]>`SELECT next_receipt_number()`;
    const number = numbers[0]?.next_receipt_number;
    if (number === undefined) throw new Error('next_receipt_number() returned no row');

    await tx.receipt.create({
      data: {
        number,
        paymentId,
        orderId: order.id,
        userId: order.userId,
        gateway: payment.gateway as never,
        gatewayReference,
        methodType: payment.method_type as never,
        // Snapshotted onto the receipt: a financial document must still say
        // what it said if the buyer later changes their name.
        customerName: user.name,
        customerEmail: user.email ?? '',
        totalMinor: payment.amount_minor,
        currency: payment.currency as never,
      },
    });

    // The cart's job is done.
    await tx.cartItem.deleteMany({
      where: { cart: { userId: order.userId }, promptId: { in: order.lines.map((l) => l.promptId) } },
    });

    logger.info(
      {
        paymentId,
        orderId: order.id,
        orderNumber: order.orderNumber,
        receiptNumber: number,
        entitlements: order.lines.length,
        source: evidence.source,
      },
      'payment settled',
    );

    return true;
  });

  // ── Strictly after the commit ──────────────────────────────────────────
  // A slow PDF or a bounced email must never roll back a payment, so nothing
  // below this line can affect whether the buyer owns what they paid for.
  if (settled) await runPostSettlement(paymentId);
  return settled;
}
