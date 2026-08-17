import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';

export const prisma = new PrismaClient();

/**
 * A buyer who has actually bought something.
 *
 * The security sweep is only meaningful against a caller whose responses are
 * non-empty: a library with no rows and an order list with no orders would pass
 * a "does not contain the prompt text" assertion trivially, and would keep
 * passing after a regression. So every fixture here produces a user with a
 * settled purchase, a receipt and an entitlement.
 */
export interface SeededBuyer {
  userId: string;
  accessToken: string;
  email: string;
  promptId: string;
  orderId: string;
  paymentId: string;
  receiptNumber: string;
}

export function signAccessToken(userId: string): string {
  return jwt.sign({ sub: userId, sid: randomUUID(), role: 'BUYER' }, process.env['JWT_PRIVATE_KEY'] as string, {
    algorithm: 'RS256',
    expiresIn: 900,
    issuer: process.env['JWT_ISSUER'] ?? 'promptly',
    audience: process.env['JWT_AUDIENCE'] ?? 'promptly-web',
  });
}

export async function seedBuyerWithPurchase(): Promise<SeededBuyer> {
  const prompt = await prisma.prompt.findFirstOrThrow({ where: { status: 'PUBLISHED' } });

  const email = `buyer-${randomUUID()}@example.test`;
  const user = await prisma.user.create({
    data: {
      name: 'Test Buyer',
      email,
      identities: { create: { provider: 'PASSWORD', providerAccountId: email } },
    },
  });

  const orderNumbers =
    await prisma.$queryRaw<{ next_order_number: string }[]>`SELECT next_order_number()`;
  const orderNumber = orderNumbers[0]?.next_order_number ?? '';

  const order = await prisma.order.create({
    data: {
      orderNumber,
      userId: user.id,
      status: 'PAID',
      subtotalMinor: prompt.priceMinor,
      taxMinor: 0,
      totalMinor: prompt.priceMinor,
      currency: prompt.currency,
      expiresAt: new Date(Date.now() + 1_800_000),
      paidAt: new Date(),
      lines: {
        create: {
          promptId: prompt.id,
          titleSnapshot: prompt.title,
          unitPriceMinor: prompt.priceMinor,
        },
      },
    },
  });

  const payment = await prisma.payment.create({
    data: {
      orderId: order.id,
      userId: user.id,
      gateway: 'STRIPE',
      gatewayReference: `pi_test_${randomUUID()}`,
      status: 'SUCCEEDED',
      methodType: 'CARD',
      amountMinor: prompt.priceMinor,
      currency: prompt.currency,
      idempotencyKey: randomUUID(),
      settledAt: new Date(),
    },
  });

  await prisma.entitlement.create({
    data: { userId: user.id, promptId: prompt.id, orderId: order.id, paymentId: payment.id },
  });

  const receiptNumbers =
    await prisma.$queryRaw<{ next_receipt_number: string }[]>`SELECT next_receipt_number()`;
  const receiptNumber = receiptNumbers[0]?.next_receipt_number ?? '';

  await prisma.receipt.create({
    data: {
      number: receiptNumber,
      paymentId: payment.id,
      orderId: order.id,
      userId: user.id,
      gateway: 'STRIPE',
      gatewayReference: payment.gatewayReference,
      methodType: 'CARD',
      customerName: user.name,
      customerEmail: email,
      totalMinor: prompt.priceMinor,
      currency: prompt.currency,
    },
  });

  return {
    userId: user.id,
    accessToken: signAccessToken(user.id),
    email,
    promptId: prompt.id,
    orderId: order.id,
    paymentId: payment.id,
    receiptNumber,
  };
}

/**
 * Clears every transactional table, leaving the seeded catalogue alone.
 *
 * `TRUNCATE`, not `DELETE`, and not scoped to one user. `payment_events` and
 * `receipts` carry `DO INSTEAD NOTHING` rules that make them append-only
 * (BRL-14), and those rules also rewrite the referential-integrity check
 * Postgres runs when deleting a parent `payments` row — so a per-user `DELETE`
 * fails with a rule error. `TRUNCATE ... CASCADE` bypasses rules, which is
 * exactly the escape hatch a test teardown should be using and application code
 * should never touch.
 */
export async function resetTransactionalTables(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      receipts, entitlements, payment_events, payments,
      order_lines, orders, cart_items, carts,
      sessions, auth_identities, otp_challenges,
      webhook_events, idempotency_records, users
    RESTART IDENTITY CASCADE
  `);
}

