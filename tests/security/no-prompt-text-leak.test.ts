import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import { prisma, resetTransactionalTables, seedBuyerWithPurchase, signAccessToken, type SeededBuyer } from '../fixtures/buyer';

/**
 * The test that must never be deleted.
 *
 * Everything else in this product is a business decision. This is the product:
 * a marketplace that sells prompt text keeps the text on the server until a
 * purchase is verified, and an endpoint that leaks it has sold nothing.
 *
 * `ALL_ENDPOINT_CALLS` is built by **walking the Express route table at
 * runtime**, not from a hand-maintained list. That is the whole point — an
 * endpoint added in a later phase is covered the moment it is registered, by a
 * developer who has never read this file. A list would go stale on the first
 * new route, and would go stale silently.
 *
 * If this test fails, do not add an exception. Find out why the text got out.
 */

interface EndpointCall {
  route: string;
  method: string;
  path: string;
  body?: unknown;
}

const BASE = '/api/v1';

/** The one route allowed to return prompt text, and only to an entitled caller. */
const PAYWALL_ROUTE = 'GET /prompts/:id/full';

interface ExpressLayer {
  route?: { path: string; methods: Record<string, boolean> };
  handle?: { stack?: ExpressLayer[] };
  name?: string;
}

/** Depth-first walk of the mounted routers. */
function collectRoutes(app: Express): { method: string; path: string }[] {
  const found: { method: string; path: string }[] = [];

  const walk = (stack: ExpressLayer[]): void => {
    for (const layer of stack) {
      if (layer.route !== undefined) {
        for (const [method, enabled] of Object.entries(layer.route.methods)) {
          if (enabled) found.push({ method: method.toUpperCase(), path: layer.route.path });
        }
        continue;
      }
      if (layer.handle?.stack !== undefined) walk(layer.handle.stack);
    }
  };

  walk((app as unknown as { _router: { stack: ExpressLayer[] } })._router.stack);
  return found;
}

/**
 * Substitutes real ids into a route pattern.
 *
 * Real ones, deliberately: a `:id` filled with a random UUID would 404
 * everywhere and the sweep would be asserting that 404 bodies contain no prompt
 * text, which they never do.
 */
function fillParams(path: string, buyer: SeededBuyer): string {
  return path
    .replace(':id/full', `${buyer.promptId}/full`)
    .replace('/prompts/:id', `/prompts/${buyer.promptId}`)
    .replace('/orders/:id', `/orders/${buyer.orderId}`)
    .replace('/receipts/:number', `/receipts/${buyer.receiptNumber}`)
    .replace(':promptId', buyer.promptId)
    .replace(':gateway', 'stripe')
    .replace(':id', buyer.paymentId)
    .replace(':number', buyer.receiptNumber);
}

let app: Express;
let buyer: SeededBuyer;
let fragment: string;
let calls: EndpointCall[];

beforeAll(async () => {
  app = createApp();
  buyer = await seedBuyerWithPurchase();

  // A distinctive run of words from deep inside a prompt body — far enough in
  // that it cannot appear in the 140-character preview, so a match means the
  // whole product came out rather than the shop window.
  const prompt = await prisma.prompt.findUniqueOrThrow({
    where: { id: buyer.promptId },
    select: { promptText: true, previewText: true },
  });
  fragment = prompt.promptText.slice(-60).trim();

  expect(prompt.previewText).not.toContain(fragment);

  calls = collectRoutes(app).map(({ method, path }) => ({
    route: `${method} ${path}`,
    method,
    path: `${BASE}${fillParams(path, buyer)}`,
  }));
});

afterAll(async () => {
  await resetTransactionalTables();
  await prisma.$disconnect();
});

describe('the paywall', () => {
  it('found routes to sweep', () => {
    // A sweep over an empty route table passes and proves nothing. This guards
    // against the walker silently failing after an Express upgrade changes the
    // internal `_router` shape.
    expect(calls.length).toBeGreaterThan(15);
  });

  it('never returns promptText outside the guarded route', async () => {
    const leaked: string[] = [];

    for (const call of calls) {
      if (call.route === PAYWALL_ROUTE) continue;

      const agent = request(app);
      const response = await (call.method === 'POST'
        ? agent.post(call.path).send({})
        : call.method === 'DELETE'
          ? agent.delete(call.path)
          : agent.get(call.path)
      )
        // Authenticated as a buyer who owns the prompt: the strictest case,
        // because every ownership-aware endpoint returns real rows for them.
        .set('Authorization', `Bearer ${buyer.accessToken}`)
        .set('Idempotency-Key', 'sweep-key');

      const body = typeof response.text === 'string' ? response.text : JSON.stringify(response.body);
      if (body.includes(fragment)) leaked.push(`${call.route} → ${String(response.status)}`);
    }

    expect(leaked).toEqual([]);
  });

  it('releases promptText through the guarded route, to an owner', async () => {
    // The negative half of the sweep. Without this, deleting the column would
    // make every other assertion pass.
    const response = await request(app)
      .get(`${BASE}/prompts/${buyer.promptId}/full`)
      .set('Authorization', `Bearer ${buyer.accessToken}`);

    expect(response.status).toBe(200);
    expect(response.body.promptText).toContain(fragment);
  });

  it('refuses the guarded route to someone who has not bought it', async () => {
    const stranger = await prisma.user.create({
      data: {
        name: 'Stranger',
        email: `stranger-${Date.now()}@example.test`,
        identities: { create: { provider: 'PASSWORD', providerAccountId: `stranger-${Date.now()}` } },
      },
    });

    const response = await request(app)
      .get(`${BASE}/prompts/${buyer.promptId}/full`)
      .set('Authorization', `Bearer ${signAccessToken(stranger.id)}`);

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('not_entitled');
    // Not even in the refusal.
    expect(JSON.stringify(response.body)).not.toContain(fragment);

    await prisma.user.delete({ where: { id: stranger.id } });
  });

  it('refuses the guarded route with no session at all', async () => {
    const response = await request(app).get(`${BASE}/prompts/${buyer.promptId}/full`);
    expect(response.status).toBe(401);
  });
});
