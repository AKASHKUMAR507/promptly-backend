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

/**
 * The data for a paid prompt, created rather than borrowed from the catalogue.
 *
 * The launch catalogue is entirely free, and a free prompt releases its text to
 * anybody — which would make the paywall tests pass for the wrong reason and
 * keep passing straight through a regression. Anything testing the guarded path
 * must own the row it tests against, so that it is guaranteed to be a row that
 * is actually guarded.
 */
async function paidPromptData() {
  const suffix = randomUUID();
  const [category, creator] = await Promise.all([
    prisma.category.findFirstOrThrow(),
    prisma.creator.findFirstOrThrow(),
  ]);

  return {
    slug: `paid-fixture-${suffix}`,
    title: `Paid fixture prompt ${suffix}`,
    categoryId: category.id,
    creatorId: creator.id,
    access: 'PAID' as const,
    priceMinor: 129900,
    currency: 'INR' as const,
    outputType: 'IMAGE' as const,
    aspect: 'R3_4' as const,
    model: 'Midjourney v6',
    tokens: 180,
    promptText:
      `A guarded fixture prompt ${suffix} — every word of this sentence sits behind ` +
      'the paywall and must never appear in a response that is not the release path.',
    previewText: 'A guarded fixture prompt',
    status: 'PUBLISHED' as const,
    publishedAt: new Date(),
  };
}

export async function seedPaidPrompt(): Promise<{
  id: string;
  priceMinor: number;
  promptText: string;
}> {
  return prisma.prompt.create({
    data: await paidPromptData(),
    select: { id: true, priceMinor: true, promptText: true },
  });
}

/** A free prompt from the seeded catalogue — the launch product, unguarded. */
export async function findFreePrompt(): Promise<{ id: string; promptText: string }> {
  return prisma.prompt.findFirstOrThrow({
    where: { status: 'PUBLISHED', access: 'FREE' },
    select: { id: true, promptText: true },
  });
}

export async function seedBuyerWithPurchase(): Promise<SeededBuyer> {
  const prompt = await prisma.prompt.create({
    data: await paidPromptData(),
    select: { id: true, priceMinor: true, currency: true, title: true, promptText: true },
  });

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

  // Fixture prompts are created per test rather than seeded, so they go too —
  // after the truncate, because order lines and entitlements reference them.
  // Matched on slug rather than on `access`, so a catalogue row deliberately
  // marked paid would survive a test run that happened to touch it.
  await prisma.prompt.deleteMany({ where: { slug: { startsWith: 'paid-fixture-' } } });
}

