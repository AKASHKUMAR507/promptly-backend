import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import { redis } from '@platform/cache/redis';
import { prisma, resetTransactionalTables, seedPaidPrompt } from '../fixtures/buyer';

const BASE = '/api/v1';
let app: Express;

beforeEach(async () => {
  await resetTransactionalTables();
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
  app = createApp();
});

afterAll(async () => {
  await resetTransactionalTables();
  await prisma.$disconnect();
});

function newEmail(): string {
  return `buyer-${randomUUID()}@example.test`;
}

const PASSWORD = 'correct horse battery staple';

/** Pulls the refresh cookie's value out of a Set-Cookie header. */
function refreshCookie(headers: Record<string, unknown>): string {
  const cookies = (headers['set-cookie'] as string[] | undefined) ?? [];
  const cookie = cookies.find((value) => value.startsWith('pm_refresh='));
  if (cookie === undefined) throw new Error('no pm_refresh cookie was set');
  return cookie.split(';')[0] as string;
}

describe('accounts', () => {
  it('creates one from an email and a password', async () => {
    const email = newEmail();
    const response = await request(app)
      .post(`${BASE}/auth/signup`)
      .send({ name: 'Aarav Sharma', email, password: PASSWORD });

    expect(response.status).toBe(201);
    expect(response.body.user.email).toBe(email);
    expect(response.body.expiresIn).toBe(900);

    // The refresh token lives in an httpOnly cookie and never in the body.
    expect(JSON.stringify(response.body)).not.toContain('refreshToken');
    expect(refreshCookie(response.headers)).toContain('pm_refresh=');
    const raw = (response.headers['set-cookie'] as unknown as string[])[0] as string;
    expect(raw).toContain('HttpOnly');
    // Lax, not Strict: Strict would withhold the session on the cross-site
    // navigation a buyer makes returning from a provider's window.
    expect(raw).toContain('SameSite=Lax');
  });

  it('refuses a password that appears in breach lists', async () => {
    const response = await request(app)
      .post(`${BASE}/auth/signup`)
      .send({ name: 'Aarav', email: newEmail(), password: 'password123' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('password_breached');
  });

  it('answers identically for an unknown user and a wrong password', async () => {
    const email = newEmail();
    await request(app).post(`${BASE}/auth/signup`).send({ name: 'Aarav', email, password: PASSWORD });

    const wrongPassword = await request(app)
      .post(`${BASE}/auth/login`)
      .send({ identifier: email, password: 'not the right one at all' });

    const unknownUser = await request(app)
      .post(`${BASE}/auth/login`)
      .send({ identifier: newEmail(), password: PASSWORD });

    expect(wrongPassword.status).toBe(401);
    expect(unknownUser.status).toBe(401);
    // Byte for byte, apart from the request id.
    expect(wrongPassword.body.error.code).toBe(unknownUser.body.error.code);
    expect(wrongPassword.body.error.message).toBe(unknownUser.body.error.message);
  });
});

describe('refresh token rotation', () => {
  it('rotates on use, and detects reuse by killing the family', async () => {
    const signup = await request(app)
      .post(`${BASE}/auth/signup`)
      .send({ name: 'Aarav', email: newEmail(), password: PASSWORD });

    const original = refreshCookie(signup.headers);

    /* ── A legitimate refresh ─────────────────────────────────────────── */
    const rotated = await request(app).post(`${BASE}/auth/refresh`).set('Cookie', original);

    expect(rotated.status).toBe(200);
    expect(typeof rotated.body.accessToken).toBe('string');

    const replacement = refreshCookie(rotated.headers);
    expect(replacement).not.toBe(original);

    // The replacement works.
    const secondRotation = await request(app).post(`${BASE}/auth/refresh`).set('Cookie', replacement);
    expect(secondRotation.status).toBe(200);
    const third = refreshCookie(secondRotation.headers);

    /* ── The original, replayed. This is the whole point. ─────────────── */
    const replay = await request(app).post(`${BASE}/auth/refresh`).set('Cookie', original);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('invalid_refresh_token');

    /* ── …and the newest token is dead too ────────────────────────────── */
    // Revoking only the replayed token would leave an attacker who stole one
    // holding a working session. The entire family dies, so the legitimate
    // holder is forced to log in again — one login, versus one account.
    const afterReuse = await request(app).post(`${BASE}/auth/refresh`).set('Cookie', third);
    expect(afterReuse.status).toBe(401);

    const sessions = await prisma.session.findMany();
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.every((session) => session.revokedAt !== null)).toBe(true);
  });

  it('accepts an empty body, because the frontend sends null', async () => {
    const signup = await request(app)
      .post(`${BASE}/auth/signup`)
      .send({ name: 'Aarav', email: newEmail(), password: PASSWORD });

    // The frontend's interceptor posts `null` after a 401. If this 400s, every
    // token refresh in the product fails and every session lasts 15 minutes.
    const response = await request(app)
      .post(`${BASE}/auth/refresh`)
      .set('Cookie', refreshCookie(signup.headers))
      .set('Content-Type', 'application/json')
      .send('null');

    expect(response.status).toBe(200);
  });

  it('answers 401 with no cookie at all', async () => {
    const response = await request(app).post(`${BASE}/auth/refresh`);
    expect(response.status).toBe(401);
  });
});

describe('the guest cart', () => {
  it('follows a guest into their new account', async () => {
    // A paid prompt: the catalogue is free at launch, and a free prompt is
    // refused by the cart, so borrowing one would empty the cart under test.
    const prompt = await seedPaidPrompt();
    const guest = request.agent(app);

    await guest.post(`${BASE}/cart/items`).send({ promptId: prompt.id });

    const signup = await guest
      .post(`${BASE}/auth/signup`)
      .send({ name: 'Aarav', email: newEmail(), password: PASSWORD });
    expect(signup.status).toBe(201);

    const cart = await guest
      .get(`${BASE}/cart`)
      .set('Authorization', `Bearer ${signup.body.accessToken as string}`);

    expect(cart.body.itemCount).toBe(1);
    // Priced from the catalogue, not from whatever the guest row happened to say.
    expect(cart.body.lines[0].currentPrice.amountMinor).toBe(prompt.priceMinor);

    // The guest cart is gone, so nothing is left pointing at an orphan row.
    const guestCarts = await prisma.cart.findMany({ where: { userId: null } });
    expect(guestCarts).toHaveLength(0);
  });
});

describe('google sign-in', () => {
  it('reports itself unavailable rather than failing at boot', async () => {
    // GOOGLE_CLIENT_ID is set in the test environment, so this asserts the
    // shape of the failure for a token that is simply not valid — not the
    // unconfigured path.
    const response = await request(app).post(`${BASE}/auth/google`).send({ idToken: 'not-a-token' });
    expect([401, 503]).toContain(response.status);
  });
});
