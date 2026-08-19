import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import { redis } from '@platform/cache/redis';
import {
  findFreePrompt,
  prisma,
  resetTransactionalTables,
  seedBuyerWithPurchase,
  seedPaidPrompt,
  signAccessToken,
} from '../fixtures/buyer';

/**
 * The free tier, and the paywall it sits beside.
 *
 * The catalogue currently gives every prompt away, so the interesting question
 * is no longer "does the paywall hold" on its own — it is whether one column on
 * one row is genuinely what decides, in both directions. These tests assert the
 * two halves against the same endpoint: a free prompt hands its text to a
 * stranger, and a paid one still refuses everybody who has not bought it.
 *
 * If the free path ever starts answering for a paid prompt, this file fails
 * before the security sweep does, and says which rule broke.
 */

const BASE = '/api/v1';
let app: Express;

beforeEach(async () => {
  app = createApp();
  await resetTransactionalTables();
  // The limiter counts in Redis and survives between tests; a run that tripped
  // it would report 429s as failures of the rules under test.
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(keys);
});

afterAll(async () => {
  await prisma.$disconnect();
  await redis.quit();
});

async function newUserToken(): Promise<string> {
  const email = `reader-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`;
  const user = await prisma.user.create({ data: { name: 'Reader', email } });
  return signAccessToken(user.id);
}

describe('a free prompt', () => {
  it('releases its text to a caller who is not signed in', async () => {
    const prompt = await findFreePrompt();

    const response = await request(app).get(`${BASE}/prompts/${prompt.id}/full`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: prompt.id, promptText: prompt.promptText });
  });

  it('is never cached by a shared cache, free or not', async () => {
    const prompt = await findFreePrompt();
    const response = await request(app).get(`${BASE}/prompts/${prompt.id}/full`);
    expect(response.headers['cache-control']).toBe('private, no-store');
  });

  it('is advertised as free, at zero, in the gallery', async () => {
    const response = await request(app).get(`${BASE}/prompts`).query({ pageSize: 60 });

    expect(response.status).toBe(200);
    const free = (response.body.items as { access: string; price: { amountMinor: number } }[])
      .filter((item) => item.access === 'free');

    expect(free.length).toBeGreaterThan(0);
    for (const item of free) expect(item.price.amountMinor).toBe(0);
  });

  it('cannot be added to a cart, because it is not for sale', async () => {
    const prompt = await findFreePrompt();
    const token = await newUserToken();

    const response = await request(app)
      .post(`${BASE}/cart/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ promptId: prompt.id });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('prompt_is_free');
  });
});

describe('a paid prompt', () => {
  it('refuses a caller who is not signed in', async () => {
    const prompt = await seedPaidPrompt();

    const response = await request(app).get(`${BASE}/prompts/${prompt.id}/full`);

    expect(response.status).toBe(401);
    expect(JSON.stringify(response.body)).not.toContain(prompt.promptText.slice(-40));
  });

  it('refuses a signed-in caller who has not bought it', async () => {
    const prompt = await seedPaidPrompt();
    const token = await newUserToken();

    const response = await request(app)
      .get(`${BASE}/prompts/${prompt.id}/full`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('not_entitled');
    expect(JSON.stringify(response.body)).not.toContain(prompt.promptText.slice(-40));
  });

  it('releases to the buyer who holds the entitlement', async () => {
    // An entitlement is not free-standing — it names the order and the payment
    // that produced it. Building one by hand would be building a purchase that
    // never happened, so this uses the fixture that settles a real one.
    const buyer = await seedBuyerWithPurchase();
    const prompt = await prisma.prompt.findUniqueOrThrow({
      where: { id: buyer.promptId },
      select: { access: true, promptText: true },
    });
    expect(prompt.access).toBe('PAID');

    const response = await request(app)
      .get(`${BASE}/prompts/${buyer.promptId}/full`)
      .set('Authorization', `Bearer ${buyer.accessToken}`);

    expect(response.status).toBe(200);
    expect(response.body.promptText).toBe(prompt.promptText);
  });

  it('is advertised at its real price, marked paid', async () => {
    const prompt = await seedPaidPrompt();

    const response = await request(app).get(`${BASE}/prompts/${prompt.id}`);

    expect(response.status).toBe(200);
    expect(response.body.access).toBe('paid');
    expect(response.body.price.amountMinor).toBe(129900);
  });
});
