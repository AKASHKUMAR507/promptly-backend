# Project Guide

**System:** Promptly Backend
**Audience:** every engineer and every AI agent working in this repository
**Read this first, every session.**
**Related documents:** [BRS](./BRS.md) · [SRS](./SRS.md) · [HLD](./HLD.md) · [LLD](./LLD.md) · [API](./API.md) · [DevOps](./DEVOPS.md) · [Project Startup](./PROJECT_STARTUP.md)

---

## 1. What this project is

`promptly-backend` — the API for **AI PROMPTS**, a marketplace that sells prompt
text. The listing shows what a prompt produced; the words themselves stay on this
server until a purchase is verified.

Its client is `payments-web`, a complete React frontend that already speaks this
API's paths. The backend was designed to that interface, not the other way around.

**Stack:** Node 20 · Express 4 · TypeScript strict · Prisma · Neon PostgreSQL 16 ·
Redis 7 · Zod · Vitest · Docker · AWS ECS Fargate.

---

## 2. The one thing that matters

> **Full prompt text leaves this server through exactly one function, and that
> function reads an entitlement row every single time.**

`EntitlementService.releasePromptText`, reached only by `GET /prompts/:id/full`.
No cache in front of it. No token claim substituting for the read. No admin
override. No second path.

Every other rule in this guide is downstream of that one. If a change you are
making would create a second way for `promptText` to reach a response, stop and
raise it — that is a product decision, not an implementation detail.

---

## 3. Reading order for a new session

1. This file.
2. [LLD §1](./LLD.md#1-repository-layout) — the file layout.
3. [API.md](./API.md) — the contract, if you are touching an endpoint.
4. Then open **only** the files the symbol index below points at.

Never bulk-read `src/`.

---

## 4. Symbol index — where to look, by question

| If the task involves… | Open only this |
|---|---|
| The paywall itself | `modules/entitlements/entitlement.service.ts` |
| What a listing may contain | `modules/catalogue/listing.mapper.ts` |
| Search, filters, pagination | `modules/catalogue/prompt.repository.ts` |
| Preview truncation | `modules/catalogue/preview.ts` |
| Guest vs user cart | `modules/cart/cart-resolver.ts` |
| Cart surviving signup | `modules/cart/cart-merge.ts` |
| Server-side pricing | `modules/checkout/checkout.service.ts` |
| Legal payment transitions | `modules/payments/payment-machine.ts` |
| **Settlement, grant, receipt** | `modules/payments/settlement.service.ts` |
| Creating a payment | `modules/payments/payment.service.ts` |
| A provider's payload shape | `modules/payments/gateways/<id>/schemas.ts` |
| A provider's translation | `modules/payments/gateways/<id>/adapter.ts` |
| The gateway contract | `modules/payments/gateways/gateway.port.ts` |
| Enabling/disabling a gateway | `modules/payments/gateways/gateway.registry.ts` |
| Webhook verification | `modules/payments/gateways/<id>/webhook.ts` |
| Missed webhooks | `modules/payments/reconciliation.job.ts` |
| Double-charge prevention | `platform/middleware/idempotency.ts` |
| Tokens, rotation, reuse detection | `modules/identity/token.service.ts` |
| Google sign-in and account linking | `modules/identity/auth.service.ts` |
| Receipt numbering | `modules/receipts/receipt-number.ts` + the `next_receipt_number()` SQL function |
| Turning any failure into a response | `platform/errors/error-handler.ts` |
| The error taxonomy | `platform/errors/app-error.ts` |
| Keeping secrets out of logs | `platform/logging/redact.ts` |
| Environment variables | `config/env.ts` + `.env.example` |
| Schema, constraints, indexes | `prisma/schema.prisma` + `prisma/migrations/` |
| Money | `domain/money.ts` |

Every module has the same shape: `*.routes.ts`, `*.controller.ts`, `*.service.ts`,
`*.repository.ts`, `*.schemas.ts`. Learn one and you know them all.

---

## 5. Invariants — do not violate without saying so out loud

1. **Money is an integer in minor units.** `{ amountMinor: 129900, currency: 'INR' }`. No floats, ever. A provider quoting decimals converts inside its adapter, by parsing the string on the decimal point — never `parseFloat(x) * 100`.
2. **The server prices.** A client-supplied amount is logged, never charged.
3. **One payment lifecycle**, the eight canonical states. Provider vocabularies are mapped by adapters; nothing else sees a provider status.
4. **Illegal transitions are rejected**, not applied.
5. **Every external payload is Zod-parsed at the boundary** before becoming a domain object.
6. **Every payment-creating endpoint requires an `Idempotency-Key`**, and the record is written before the provider is called.
7. **A payment settles only on verified provider evidence** — a signature-checked webhook or an authenticated server-to-server fetch.
8. **Settlement, entitlement grant and receipt issue are one transaction.** No exceptions, no "we'll fix it in a job".
9. **`promptText` is never in a select outside the release path.** Not for logging, not for debugging, not "just this once".
10. **User-scoped queries filter by `userId` in the `where` clause.** Never fetch then compare. A foreign resource is `404`, not `403`.
11. **Redis is never a source of truth for money.**
12. **Env is validated at boot and throws.** It never fails at checkout.
13. **Financial history is append-only.** `PaymentEvent` and `Receipt` are never updated or deleted.
14. **Prisma is importable only inside repositories.** ESLint enforces it.
15. **Express types are importable only inside controllers, routes and middleware.** ESLint enforces it.

---

## 6. Layer rules

| Layer | May import | Must not import |
|---|---|---|
| `domain/` | zod | everything else |
| `platform/` | domain, node, libraries | `modules/` |
| `modules/*/repository.ts` | prisma, domain, platform | express, other modules |
| `modules/*/service.ts` | own repository, domain, platform | express, `req`/`res`, other modules' repositories |
| `modules/*/controller.ts` | own service, express, platform | prisma |
| `modules/payments/gateways/*` | platform, domain | other gateways, other modules |

Cross-module reads go through the other module's **service**, never its
repository. The rules are lint-enforced because a rule nobody checks is a
suggestion.

---

## 7. Coding standards

### 7.1 TypeScript

- `strict: true`. No `any` in application code; `unknown` plus a Zod parse instead.
- No non-null assertions (`!`) except immediately after a check the compiler cannot see — and then with a comment saying why.
- Prefer `type` for shapes, `interface` for contracts others implement.
- Exported functions get explicit return types. Inference is fine internally.
- No default exports.

### 7.2 Naming

| Thing | Convention | Example |
|---|---|---|
| Files | kebab-case | `payment-machine.ts` |
| Types, classes | PascalCase | `PaymentService`, `Listing` |
| Functions, variables | camelCase | `releasePromptText` |
| Constants | SCREAMING_SNAKE | `PREVIEW_MAX` |
| Database tables | snake_case plural | `payment_events` |
| Database columns | snake_case | `amount_minor` |
| Money fields | always `*Minor` | `totalMinor`, `unitPriceMinor` |

The `Minor` suffix is not decoration. It is how a reviewer sees at a glance that a
number is paise and not rupees, and it is the reason a units bug is catchable in a
diff.

### 7.3 Comments

Comment **why**, not what. The codebase's own house style — inherited from the
frontend — is a short paragraph above anything whose reasoning is not obvious from
the code:

```ts
/**
 * Presenting a token that was already rotated means one of two things: a replay
 * attack, or a stolen token racing the legitimate holder. Both are answered the
 * same way — kill the entire family. A false positive costs one login; a false
 * negative costs an account.
 */
```

Do not narrate the obvious. Do explain a constraint, a tradeoff, or a decision a
future reader would otherwise undo.

### 7.4 Errors

Throw typed errors from services. Never build a response in a service.

```ts
// service — good
if (!entitlement) throw new ForbiddenError('not_entitled');

// service — wrong: services do not know about HTTP
return res.status(403).json({ error: 'not entitled' });
```

Every error code that reaches a client must appear in [API §1.4](./API.md#14-errors).

### 7.5 Validation

Every route validates with Zod at the boundary. The schema is the documentation
and the OpenAPI source; there is no second description of the same shape.

```ts
router.get('/prompts',
  optionalAuth,
  validate({ query: ListPromptsQuery }),
  catalogueController.list);
```

### 7.6 Database

- Reads and writes go through repositories.
- Every query that returns user data filters by `userId` in the `where` clause.
- `select` explicitly. `include` everything is how `promptText` eventually escapes.
- Anything that must be atomic uses `withTransaction`.
- No raw SQL without bound parameters.

---

## 8. Git and pull requests

### 8.1 Branches

```
main                      protected; always deployable
feat/<scope>-<summary>    feat/cart-guest-merge
fix/<scope>-<summary>     fix/webhook-signature-skew
chore/<summary>
docs/<summary>
```

### 8.2 Commits — Conventional Commits

```
feat(payments): verify razorpay webhook signature over the raw body
fix(cart): re-read prices when merging a guest cart
docs(api): document the checkout session envelope
```

Types: `feat fix docs refactor test chore perf build ci`.

### 8.3 Pull request checklist

- [ ] Tests fail without the change and pass with it
- [ ] `npm run typecheck && npm run lint && npm test` green
- [ ] [API.md](./API.md) updated if any request or response shape changed
- [ ] `openapi.json` regenerated if any contract changed
- [ ] Migration is expand/contract compatible ([DevOps §4.3](./DEVOPS.md#43-migration-strategy--expand-and-contract))
- [ ] No new path can return `promptText`
- [ ] No secret, token or prompt text in a log line
- [ ] User-scoped queries filter by `userId` in the `where` clause
- [ ] New endpoint added to the security sweep's route table

---

## 9. Testing

| Kind | Location | Runs against |
|---|---|---|
| Unit | `tests/unit/` | Pure functions: state machine, money, preview, decimal parsing |
| Integration | `tests/integration/` | Real Postgres via Testcontainers, real migrations, real constraints |
| Contract | `tests/contract/` | The frontend's own Zod schemas |
| Security | `tests/security/` | The whole route table |
| Provider | `tests/providers/` | Recorded sandbox fixtures via Nock |

### 9.1 Coverage gates

| Area | Minimum |
|---|---|
| Overall | 80% |
| `modules/payments/**` | 95% |
| `modules/entitlements/**` | 95% |
| `modules/identity/**` | 95% |

### 9.2 Rules

- Never mock the database in integration tests. Constraints are where several business rules actually live, and a mock has none of them.
- Never mock the code under test.
- One behaviour per test; the name states the behaviour.
- Every bug fix starts with a failing test.

### 9.3 The test that must never be deleted

```ts
// tests/security/no-prompt-text-leak.test.ts
it('never returns promptText outside the guarded route', async () => {
  for (const call of ALL_ENDPOINT_CALLS) {
    const res = await call(agent);
    if (call.route === 'GET /prompts/:id/full') continue;
    expect(JSON.stringify(res.body)).not.toContain(SEEDED_PROMPT_TEXT_FRAGMENT);
  }
});
```

`ALL_ENDPOINT_CALLS` is built by walking the Express route table, so a new
endpoint is covered the moment it is registered. If this test is failing, do not
add an exception — find out why the text got out.

**There are two defences here, and this test sees only one of them.** It proves
nothing reaches the wire. `tests/security/projection-boundary.test.ts` proves
something separate and stronger: `promptText` is never *loaded* on a listing
path at all, because it is not in `LISTING_SELECT`. A value that was never
selected cannot leak through a logging middleware, an error serialiser, a
debugger or a heap dump — none of which are routes, and none of which the sweep
would catch.

That the two are genuinely independent was established by trying to break them.
Adding `promptText` back to `LISTING_SELECT` does **not** fail the sweep,
because `toListing` builds its result field by field rather than spreading the
row. Making `toListing` spread does fail it, on `GET /prompts`,
`GET /prompts/:id` and `GET /library` at once. Keep both tests: either one alone
lets the other rot silently.

---

## 10. Recipes

### 10.1 Add an endpoint

1. Zod schemas in `modules/<module>/<module>.schemas.ts`.
2. Repository method — explicit `select`, `userId` in the `where` if user-scoped.
3. Service method — business rules, typed errors, no Express.
4. Controller — parse, call, respond.
5. Register in `<module>.routes.ts` with `validate`, auth and rate-limit middleware.
6. Integration test, including the unauthorised and foreign-resource cases.
7. Document in [API.md](./API.md); regenerate `openapi.json`.

### 10.2 Add a payment gateway

The design makes this one folder, exactly as it is on the frontend.

1. Add the id to `domain/gateway-id.ts` and the `GatewayId` enum in `schema.prisma`; migrate.
2. Create `modules/payments/gateways/<id>/{client.ts,schemas.ts,adapter.ts,webhook.ts,index.ts}`.
3. Register it in `gateway.registry.ts` — `Record<GatewayId, GatewayPort>` turns a missing adapter into a compile error.
4. Add the status translation to the table in [LLD §4.8](./LLD.md#48-gateway-port-and-adapters).
5. Add secrets to `config/env.ts`, `.env.example` and Secrets Manager.
6. Add the endpoint group to `payment.routes.ts` and [API §6](./API.md#6-checkout-orders-and-payments).
7. Add recorded sandbox fixtures and adapter tests.
8. Add the gateway to `ENABLED_GATEWAYS` for the environment.

Nothing else changes. If you find yourself editing `payment.service.ts` or
`settlement.service.ts` to add a provider, the abstraction has been broken —
fix that instead.

### 10.3 Add a catalogue field

1. Column in `schema.prisma`; migration.
2. Add it to `LISTING_SELECT` **only if it is public.** Ask that question explicitly.
3. Extend `Listing` and `toListing`.
4. **Coordinate with the frontend** — its `PromptSchema` will reject an unknown-shaped response only if the field is required there, but a field the client needs and does not get is a runtime failure. See [API §12](./API.md#12-coordinated-frontend-changes).
5. Update the seed and [API §3](./API.md#3-catalogue).

### 10.4 Change a business rule

1. Update [BRS §6](./BRS.md#6-business-rules).
2. Update the affected requirement in [SRS](./SRS.md).
3. Change the code and the test.
4. Say so in the pull request description.

**A stale document is a bug.** The same rule the frontend's `CLAUDE.md` states,
for the same reason: these documents are the only thing that makes the system
comprehensible to whoever arrives next.

---

## 11. Working agreement

- **Surgical changes only.** Fix the root cause, not the symptom.
- **One correct path.** No fallbacks, no compatibility shims, no "temporary" second way to do a thing.
- **Throw on unmet preconditions** rather than degrading silently. A payment that half-works is worse than one that fails loudly.
- **Let TypeScript catch what TypeScript can catch.** Do not add runtime guards for what the types already prove.
- **Let the database catch what the database can catch.** A unique constraint is worth more than a check-then-insert, because it holds under concurrency and the check does not.
- **When something contradicts a document, say so and update the document in the same change.**

---

## 12. Commands

```bash
npm run dev              # tsx watch
npm run build            # tsc → dist/
npm start                # node dist/server.js
npm run typecheck        # tsc --noEmit
npm run lint             # eslint, zero warnings tolerated
npm run format           # prettier

npm test                 # vitest, all suites
npm run test:unit
npm run test:integration # needs Docker (Testcontainers)
npm run test:contract
npm run test:coverage

npm run db:migrate       # prisma migrate dev
npm run db:deploy        # prisma migrate deploy (CI/production)
npm run db:studio        # prisma studio
npm run db:seed          # seed catalogue + categories
npm run db:reset         # drop, migrate, seed — local only

npm run openapi:generate # regenerate openapi/openapi.json from the Zod schemas
```

**Before declaring any change done:** `npm run typecheck && npm run lint && npm test`.

---

## 13. Relationship to `payments-web`

The frontend lives at `D:\claude\payments-web` and is complete. Read its
`CLAUDE.md` before changing anything that crosses the boundary.

| Frontend file | Why it matters here |
|---|---|
| `src/payments/domain/payment.ts` | The canonical status, method and request types. Ours mirror them. |
| `src/payments/domain/money.ts` | Money is an integer in minor units. Non-negotiable on both sides. |
| `src/test/msw/handlers.ts` | The provider-native response shapes our endpoints must produce |
| `src/features/marketplace/api/prompts-api.ts` | The Zod schemas our catalogue responses must satisfy |
| `src/features/marketplace/api/prompts-data.ts` | The ten permitted category names |
| `src/core/http/client.ts` | The auth headers and refresh behaviour we must support |
| `src/features/marketplace/types/index.ts` | `Listing`, `Receipt` and the aspect/outputType enumerations |

Four coordinated changes to the frontend are required and are specified in
[API §12](./API.md#12-coordinated-frontend-changes). Everything else there stays
as it is. **Do not change the frontend's payment abstraction to suit the
backend** — it is the better-designed half of this system, and the backend was
shaped to fit it deliberately.
