import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import { redis } from '@platform/cache/redis';
import { prisma, resetTransactionalTables, seedPaidPrompt } from '../fixtures/buyer';

/**
 * The whole purchase, end to end, against the real application.
 *
 * Only the provider is faked, and only at the edge — `stripeClient()` returns a
 * stub, and everything downstream of it is the code that will run against a
 * live Stripe key: the same adapter, the same state machine, the same
 * settlement transaction, the same webhook route reading the same raw body.
 *
 * That boundary is deliberate. A test that mocked the gateway *port* would
 * prove the orchestration works and nothing about whether the Stripe adapter
 * translates correctly; a test that called Stripe's sandbox would prove both
 * and be unrunnable in CI without a secret. Faking the SDK client is the line
 * that keeps the adapter under test.
 */

const intents = new Map<string, { amount: number; currency: string; status: string; metadata: Record<string, string> }>();

vi.mock('@modules/payments/gateways/stripe/stripe.client', () => ({
  stripeClient: () => ({
    paymentIntents: {
      create: (
        params: { amount: number; currency: string; metadata: Record<string, string> },
      ) => {
        const id = `pi_test_${randomUUID().slice(0, 8)}`;
        intents.set(id, {
          amount: params.amount,
          currency: params.currency,
          // `processing`, not `succeeded`: a provider that settled inside the
          // create call would let a broken webhook path pass review unnoticed.
          status: 'processing',
          metadata: params.metadata,
        });
        return Promise.resolve({ id, ...intents.get(id), client_secret: `${id}_secret`, created: 1_700_000_000, object: 'payment_intent' });
      },
      retrieve: (id: string) => {
        const intent = intents.get(id);
        if (intent === undefined) return Promise.reject(new Error('No such payment_intent'));
        return Promise.resolve({ id, ...intent, client_secret: `${id}_secret`, created: 1_700_000_000, object: 'payment_intent' });
      },
    },
    webhooks: {
      // The signature check itself is Stripe's code and is exercised by their
      // own library; what this test is for is everything after it.
      constructEvent: (body: Buffer) => JSON.parse(body.toString('utf8')) as unknown,
    },
  }),
  resetStripeClient: () => undefined,
}));

const BASE = '/api/v1';
let app: Express;

beforeEach(async () => {
  await resetTransactionalTables();
  intents.clear();

  // Signup is limited to 5/hour/IP, and every test here comes from one IP.
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);

  app = createApp();
});

afterAll(async () => {
  await resetTransactionalTables();
  await prisma.$disconnect();
});

interface Session {
  accessToken: string;
  cookies: string[];
}

async function signup(): Promise<Session> {
  const response = await request(app)
    .post(`${BASE}/auth/signup`)
    .send({
      name: 'Aarav Sharma',
      email: `buyer-${randomUUID()}@example.test`,
      password: 'correct horse battery staple',
    });

  expect(response.status).toBe(201);
  return {
    accessToken: response.body.accessToken as string,
    cookies: (response.headers['set-cookie'] as unknown as string[]) ?? [],
  };
}

/**
 * Two prompts that are actually for sale.
 *
 * Seeded per test rather than borrowed from the catalogue: the launch
 * catalogue is entirely FREE, and a free prompt cannot be bought at all, so a
 * purchase test that read the catalogue would be testing the refusal path
 * while claiming to test the purchase.
 */
async function twoPrompts(): Promise<{ id: string; priceMinor: number }[]> {
  const first = await seedPaidPrompt();
  const second = await seedPaidPrompt();
  return [
    { id: first.id, priceMinor: first.priceMinor },
    { id: second.id, priceMinor: second.priceMinor },
  ];
}

describe('a purchase, end to end', () => {
  it('takes a guest from an empty cart to an owned prompt', async () => {
    const prompts = await twoPrompts();
    const expectedTotal = prompts.reduce((sum, p) => sum + p.priceMinor, 0);

    /* ── 1. A guest fills a cart, with no account ──────────────────────── */
    const guest = request.agent(app);
    for (const prompt of prompts) {
      const added = await guest.post(`${BASE}/cart/items`).send({ promptId: prompt.id });
      expect(added.status).toBe(200);
    }

    const guestCart = await guest.get(`${BASE}/cart`);
    expect(guestCart.body.itemCount).toBe(2);
    expect(guestCart.body.total.amountMinor).toBe(expectedTotal);

    /* ── 2. The login wall ─────────────────────────────────────────────── */
    const wall = await request(app).post(`${BASE}/checkout/session`);
    expect(wall.status).toBe(401);

    /* ── 3. Signing up carries the guest cart across ───────────────────── */
    const signupResponse = await guest.post(`${BASE}/auth/signup`).send({
      name: 'Aarav Sharma',
      email: `buyer-${randomUUID()}@example.test`,
      password: 'correct horse battery staple',
    });
    expect(signupResponse.status).toBe(201);
    const token = signupResponse.body.accessToken as string;

    const mergedCart = await guest.get(`${BASE}/cart`).set('Authorization', `Bearer ${token}`);
    expect(mergedCart.body.itemCount).toBe(2);

    /* ── 4. Checkout prices it, from the catalogue ─────────────────────── */
    const session = await guest
      .post(`${BASE}/checkout/session`)
      .set('Authorization', `Bearer ${token}`);

    expect(session.status).toBe(201);
    expect(session.body.total.amountMinor).toBe(expectedTotal);
    expect(session.body.lines).toHaveLength(2);
    // PayPal cannot settle INR, so it is absent by capability.
    expect(session.body.availableMethods.every((m: { gateway: string }) => m.gateway !== 'paypal')).toBe(true);

    const orderId = session.body.orderId as string;

    // Calling again with an unchanged cart returns the SAME order.
    const again = await guest.post(`${BASE}/checkout/session`).set('Authorization', `Bearer ${token}`);
    expect(again.body.orderId).toBe(orderId);

    /* ── 5. The client lies about the amount; the server charges its own ─ */
    const idempotencyKey = randomUUID();
    const intent = await guest
      .post(`${BASE}/payments/stripe/intents`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({
        orderId,
        amount: { amountMinor: 100, currency: 'INR' }, // ← a hundred paise
        methodType: 'card',
        customer: { id: 'x', email: 'aarav@example.test', name: 'Aarav Sharma' },
        idempotencyKey,
        returnUrl: 'http://localhost:5173/checkout',
        metadata: {},
      });

    expect(intent.status).toBe(201);
    // Provider-native: minor units, lower-case currency, a client secret.
    expect(intent.body.amount).toBe(expectedTotal);
    expect(intent.body.currency).toBe('inr');
    expect(intent.body.client_secret).toContain('_secret');

    const intentId = intent.body.id as string;
    expect(intents.get(intentId)?.amount).toBe(expectedTotal);

    /* ── 6. The same key again is a replay, not a second charge ────────── */
    const replay = await guest
      .post(`${BASE}/payments/stripe/intents`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({
        orderId,
        amount: { amountMinor: 100, currency: 'INR' },
        methodType: 'card',
        customer: { id: 'x', email: 'aarav@example.test', name: 'Aarav Sharma' },
        idempotencyKey,
        returnUrl: 'http://localhost:5173/checkout',
        metadata: {},
      });

    expect(replay.body.id).toBe(intentId);
    expect(intents.size).toBe(1);
    expect(await prisma.payment.count()).toBe(1);

    /* ── 7. Nothing is owned yet ───────────────────────────────────────── */
    expect(await prisma.entitlement.count()).toBe(0);
    const lockedOut = await guest
      .get(`${BASE}/prompts/${prompts[0]!.id}/full`)
      .set('Authorization', `Bearer ${token}`);
    expect(lockedOut.status).toBe(403);

    /* ── 8. The webhook settles it ─────────────────────────────────────── */
    const paymentId = intents.get(intentId)!.metadata['paymentId'] as string;
    const event = webhookEvent(intentId, expectedTotal, paymentId);

    const delivered = await request(app)
      .post(`${BASE}/webhooks/stripe`)
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', 'test')
      .send(event);
    expect(delivered.body).toEqual({ received: true });

    await settled(paymentId);

    /* ── 9. Two prompts, one payment, ONE receipt ──────────────────────── */
    expect(await prisma.entitlement.count()).toBe(2);
    expect(await prisma.receipt.count()).toBe(1);

    const receipts = await guest.get(`${BASE}/receipts`).set('Authorization', `Bearer ${token}`);
    expect(receipts.body.items).toHaveLength(1);
    const receipt = receipts.body.items[0];
    expect(receipt.number).toMatch(/^AIP-\d{4}-\d{4}$/);
    expect(receipt.total.amountMinor).toBe(expectedTotal);
    expect(receipt.lines).toHaveLength(2);

    /* ── 10. The library, and the text ─────────────────────────────────── */
    const library = await guest.get(`${BASE}/library`).set('Authorization', `Bearer ${token}`);
    expect(library.body.items).toHaveLength(2);
    expect(library.body.items[0]).not.toHaveProperty('promptText');
    expect(library.body.items[0].receiptNumber).toBe(receipt.number);

    const unlocked = await guest
      .get(`${BASE}/prompts/${prompts[0]!.id}/full`)
      .set('Authorization', `Bearer ${token}`);
    expect(unlocked.status).toBe(200);
    expect(unlocked.body.promptText.length).toBeGreaterThan(140);

    /* ── 11. The cart is emptied, the order is paid ────────────────────── */
    const emptied = await guest.get(`${BASE}/cart`).set('Authorization', `Bearer ${token}`);
    expect(emptied.body.itemCount).toBe(0);

    const orders = await guest.get(`${BASE}/orders`).set('Authorization', `Bearer ${token}`);
    expect(orders.body.items[0].status).toBe('PAID');
    expect(orders.body.items[0].receiptNumber).toBe(receipt.number);

    /* ── 12. The PDF says what the JSON says ───────────────────────────── */
    const pdf = await guest
      .get(`${BASE}/receipts/${receipt.number}/pdf`)
      .set('Authorization', `Bearer ${token}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('settles a redelivered webhook exactly once', async () => {
    const { token, orderId, prompts } = await orderReadyToPay();
    const key = randomUUID();

    const intent = await pay(token, orderId, key);
    const intentId = intent.body.id as string;
    const paymentId = intents.get(intentId)!.metadata['paymentId'] as string;
    const total = prompts.reduce((sum, p) => sum + p.priceMinor, 0);

    const event = webhookEvent(intentId, total, paymentId);

    const first = await deliver(event);
    expect(first.body).toEqual({ received: true });
    await settled(paymentId);

    const second = await deliver(event);
    // The dedupe record catches it before settlement is even attempted.
    expect(second.body).toEqual({ received: true, duplicate: true });

    expect(await prisma.receipt.count()).toBe(1);
    expect(await prisma.entitlement.count()).toBe(prompts.length);
  });

  it('records a mismatched amount and refuses to settle', async () => {
    const { token, orderId, prompts } = await orderReadyToPay();
    const key = randomUUID();

    const intent = await pay(token, orderId, key);
    const intentId = intent.body.id as string;
    const paymentId = intents.get(intentId)!.metadata['paymentId'] as string;
    const total = prompts.reduce((sum, p) => sum + p.priceMinor, 0);

    // One rupee short of what we recorded.
    await deliver(webhookEvent(intentId, total - 100, paymentId));
    await new Promise((resolve) => setTimeout(resolve, 400));

    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(payment.status).not.toBe('SUCCEEDED');
    expect(await prisma.entitlement.count()).toBe(0);
    expect(await prisma.receipt.count()).toBe(0);

    const events = await prisma.webhookEvent.findMany();
    expect(events[0]?.status).toBe('MISMATCHED');
  });

  it('refuses a second live attempt on one order', async () => {
    const { token, orderId } = await orderReadyToPay();

    await pay(token, orderId, randomUUID());
    const second = await pay(token, orderId, randomUUID());

    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('payment_in_progress');
  });

  it('rejects a payment with the same key and a different body', async () => {
    const { token, orderId } = await orderReadyToPay();
    const key = randomUUID();

    await pay(token, orderId, key);
    const changed = await request(app)
      .post(`${BASE}/payments/stripe/intents`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send({
        orderId,
        amount: { amountMinor: 999, currency: 'INR' },
        methodType: 'card',
        customer: { id: 'x', email: 'a@example.test', name: 'A' },
        idempotencyKey: key,
        returnUrl: 'http://localhost:5173/checkout',
        metadata: { changed: 'yes' },
      });

    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('idempotency_key_reuse');
  });

  it('requires an Idempotency-Key at all', async () => {
    const { token, orderId } = await orderReadyToPay();

    const response = await request(app)
      .post(`${BASE}/payments/stripe/intents`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        amount: { amountMinor: 1, currency: 'INR' },
        methodType: 'card',
        customer: { id: 'x', email: 'a@example.test', name: 'A' },
        idempotencyKey: randomUUID(),
        returnUrl: 'http://localhost:5173/checkout',
        metadata: {},
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('idempotency_key_required');
  });

  it('answers 404 for another buyer’s order, never 403', async () => {
    const { orderId } = await orderReadyToPay();
    const stranger = await signup();

    const response = await request(app)
      .get(`${BASE}/orders/${orderId}`)
      .set('Authorization', `Bearer ${stranger.accessToken}`);

    expect(response.status).toBe(404);
  });
});

/* ── Helpers ─────────────────────────────────────────────────────────────── */

function webhookEvent(intentId: string, amount: number, paymentId: string): object {
  return {
    id: `evt_${randomUUID().slice(0, 8)}`,
    type: 'payment_intent.succeeded',
    data: {
      object: {
        id: intentId,
        object: 'payment_intent',
        status: 'succeeded',
        amount,
        currency: 'inr',
        client_secret: `${intentId}_secret`,
        created: 1_700_000_000,
        metadata: { paymentId },
      },
    },
  };
}

function deliver(event: object) {
  return request(app)
    .post(`${BASE}/webhooks/stripe`)
    .set('Content-Type', 'application/json')
    .set('Stripe-Signature', 'test')
    .send(event);
}

/**
 * The webhook route acknowledges before it processes, on purpose — providers
 * retry anything slower than a few seconds. So a test that asserts immediately
 * after delivery is asserting against a race, and has to wait for the work.
 */
async function settled(paymentId: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    if (payment?.status === 'SUCCEEDED') return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`payment ${paymentId} did not settle`);
}

async function orderReadyToPay(): Promise<{
  token: string;
  orderId: string;
  prompts: { id: string; priceMinor: number }[];
}> {
  const prompts = await twoPrompts();
  const agent = request.agent(app);

  const created = await agent.post(`${BASE}/auth/signup`).send({
    name: 'Aarav Sharma',
    email: `buyer-${randomUUID()}@example.test`,
    password: 'correct horse battery staple',
  });
  const token = created.body.accessToken as string;

  for (const prompt of prompts) {
    await agent
      .post(`${BASE}/cart/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ promptId: prompt.id });
  }

  const session = await agent.post(`${BASE}/checkout/session`).set('Authorization', `Bearer ${token}`);
  return { token, orderId: session.body.orderId as string, prompts };
}

function pay(token: string, orderId: string, key: string) {
  return request(app)
    .post(`${BASE}/payments/stripe/intents`)
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', key)
    .send({
      orderId,
      amount: { amountMinor: 1, currency: 'INR' },
      methodType: 'card',
      customer: { id: 'x', email: 'a@example.test', name: 'A' },
      idempotencyKey: key,
      returnUrl: 'http://localhost:5173/checkout',
      metadata: {},
    });
}
