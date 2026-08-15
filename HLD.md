# High-Level Design (HLD)

**System:** Promptly Backend
**Document version:** 1.0
**Related documents:** [BRS](./BRS.md) · [SRS](./SRS.md) · [LLD](./LLD.md) · [API](./API.md) · [DevOps](./DEVOPS.md) · [Project Guide](./PROJECT_GUIDE.md) · [Project Startup](./PROJECT_STARTUP.md)

---

## 1. Architectural goals

The design is driven by five properties, in priority order. Where they conflict,
the higher one wins.

1. **The paywall cannot be worked around.** Exactly one code path releases prompt
   text, and it reads the database every time.
2. **Money is never wrong.** The server prices, the provider confirms, the
   transition is legal, the record is append-only.
3. **The frontend does not have to be rewritten.** The API is designed to the
   interface `payments-web` already speaks.
4. **A gateway is an implementation detail.** The backend mirrors the frontend's
   ports-and-adapters shape so adding a fifth provider is one folder.
5. **Every container is disposable.** No state in the process.

---

## 2. System context

```
                                   ┌────────────────────────────┐
                                   │        End user            │
                                   └──────────────┬─────────────┘
                                                  │ HTTPS
                                   ┌──────────────▼─────────────┐
                                   │   payments-web (React SPA) │
                                   │   CloudFront + S3          │
                                   └──────────────┬─────────────┘
                                                  │ HTTPS/JSON  (Bearer + refresh cookie)
┌─────────────────────────────────────────────────▼──────────────────────────────────────┐
│                                  PROMPTLY BACKEND                                       │
│                          Node 20 · Express · TypeScript                                 │
│                                                                                         │
│   ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌─────────────────┐  │
│   │ Catalogue│ │   Cart   │ │ Identity │ │ Checkout │ │ Payments │ │ Entitlements    │  │
│   │          │ │          │ │          │ │  Orders  │ │ Gateways │ │ Library Receipts│  │
│   └──────────┘ └──────────┘ └──────────┘ └──────────┘ └──────────┘ └─────────────────┘  │
└───────┬────────────────────┬──────────────────┬────────────────────────┬────────────────┘
        │                    │                  │                        │
        ▼                    ▼                  ▼                        ▼
┌───────────────┐   ┌────────────────┐  ┌───────────────┐   ┌──────────────────────────┐
│ Neon Postgres │   │ Redis          │  │ S3            │   │ External providers       │
│ (pooled)      │   │ cache · limits │  │ receipt PDFs  │   │ Stripe · Razorpay        │
│ source of     │   │ locks · OTP    │  │ 7-yr archive  │   │ PayPal · Cashfree        │
│ truth         │   │ (never money)  │  │               │   │ Google · Email · SMS     │
└───────────────┘   └────────────────┘  └───────────────┘   └──────────────────────────┘
                                                                       │
                                                          webhooks ────┘ (signature-verified)
```

**Trust boundaries.** Everything left of the provider column is ours. The SPA is
untrusted: it holds no secret, it names no price, and its claim of ownership is
never believed. Providers are semi-trusted: their webhooks are believed only
after a signature check on the raw body.

---

## 3. Architectural style

### 3.1 Layered modular monolith

One deployable, internally partitioned by domain module. A monolith is the right
choice here for a specific reason, not by default: **settlement, entitlement
grant and receipt issue must be one database transaction** (SRS FR-6.7, FR-7.2).
Splitting them across services would replace a transaction with a saga and add a
class of failure — a charge with no library entry — that the business cannot
absorb at this stage.

The module boundaries are drawn so that extraction stays possible later. The
catalogue is the obvious first candidate: it is read-only, high-traffic, and
touches nothing transactional.

```
┌──────────────────────────────────────────────────────────┐
│ HTTP layer      routes · middleware · validation · errors │  Express-aware
├──────────────────────────────────────────────────────────┤
│ Application     services · use cases · transactions       │  no Express, no Prisma
├──────────────────────────────────────────────────────────┤
│ Domain          entities · money · state machine · rules  │  pure TypeScript
├──────────────────────────────────────────────────────────┤
│ Infrastructure  Prisma · Redis · S3 · provider clients    │  no business rules
└──────────────────────────────────────────────────────────┘
```

Dependencies point downward only. Domain imports nothing but Zod. This mirrors
the frontend's own layer rules and is enforced the same way — by lint, not by
convention (Project Guide §5).

### 3.2 Ports and adapters for gateways

The frontend has one `PaymentGateway` interface and four adapters. The backend
mirrors it exactly:

```
                    application code
                           │  depends only on ↓
                  ┌────────▼─────────┐
                  │  GatewayPort     │   createPayment · fetchStatus
                  │  (interface)     │   capture · refund · verifyWebhook
                  └────────▲─────────┘
        ┌────────────┬─────┴──────┬────────────┐
   StripeAdapter  Razorpay     PayPal      Cashfree
        └────────────┴────────────┴────────────┘
                  provider SDK / HTTP
```

Application services never name a provider. `GatewayRegistry` resolves an id to
an adapter; adding a provider is one folder plus one registry line, and the
`Record<GatewayId, GatewayPort>` type makes a missing adapter a compile error —
the same trick the frontend uses.

**Why the API surface is provider-shaped anyway.** The frontend's adapters expect
provider-native payloads (`client_secret`, `payment_session_id`, PayPal `links`),
because that is what they were written and tested against. So the backend exposes
four endpoint groups whose *responses* are provider-native, while everything
behind the controller is canonical. The translation boundary sits in the
controller, which is exactly where the frontend puts it too — in mirror image.

---

## 4. Module decomposition

| Module | Owns | Depends on | Notes |
|---|---|---|---|
| **catalogue** | prompts, categories, creators, search, `previewText` derivation | — | Read-only in Phase 1. Only module that may read `promptText`, and only to derive a preview or answer FR-6.1. |
| **identity** | users, credentials, Google, sessions, tokens, OTP | — | Issues the access token everything else consumes |
| **cart** | carts, lines, guest tokens, merge-on-login | catalogue, identity | The only module that tolerates an anonymous caller and still writes |
| **checkout** | orders, order lines, re-pricing, expiry | cart, catalogue, entitlements | Turns a mutable cart into an immutable order |
| **payments** | payments, events, state machine, idempotency, gateway adapters, webhooks | checkout | Never grants anything itself; it emits `PaymentSettled` |
| **entitlements** | entitlements, library | catalogue | The paywall. Grants only from settlement. |
| **receipts** | receipt records, numbering, PDF, archival | payments, checkout | One per settled payment |
| **notifications** | email, SMS | — | Always out-of-band; never blocks a transaction |
| **admin** | support reads, refunds | all | Separate router, separate role, fully audited |
| **platform** | config, logging, errors, http, middleware, jobs | — | Cross-cutting; no business rules |

### 4.1 The one inward-facing rule

`entitlements` exposes a grant function that **only** `payments` may call, and
only from inside the settlement transaction. It is not reachable from any HTTP
route. There is no admin "grant entitlement" endpoint in Phase 1. This is
deliberate: the number of ways to acquire a prompt should be exactly one.

---

## 5. Key flows

### 5.1 Browse (public, cacheable)

```
Client ─GET /prompts?page=2&category=Nature&query=fog ──► CatalogueController
                                                              │ Zod-validate query
                                                              ▼
                                                        CatalogueService
                                                              │ build tsquery + filters
                                                              ▼
                                                        PromptRepository
                                                              │ SELECT … GIN index
                                                              ▼
                                                     project → Listing[]
                                                     (promptText never selected)
Client ◄── 200 { items, page } ETag, Cache-Control: public, max-age=60
```

The projection is a `select` clause, not a delete-after-fetch. `promptText` is
never loaded into memory on this path, so it cannot leak through a logging
middleware, an error serialiser, or a future careless spread.

### 5.2 Guest cart → signup → merge

```
Guest ─POST /cart/items {promptId}──► issue pm_cart cookie, create guest cart, add line
Guest ─POST /auth/google {idToken}─► verify with Google JWKS
                                     upsert user, create session
                                     ┌─ read pm_cart cookie
                                     ├─ union guest lines into user cart
                                     ├─ re-read prices from catalogue
                                     ├─ drop already-owned prompts
                                     ├─ delete guest cart, clear cookie
                                     └─ merge failure ⇒ log, login still succeeds
Buyer ◄── 200 { accessToken, user } + Set-Cookie: refresh
```

The merge is deliberately best-effort (SRS FR-3.17). Losing a cart line is
recoverable by the user in seconds; failing their login is not.

### 5.3 Checkout and payment — the money path

```
Buyer ─POST /checkout/session ────────► CheckoutService
   (401 if unauthenticated — the wall)      │ load SERVER cart
                                            │ re-read every price   ← BRL-2
                                            │ drop owned prompts
                                            │ create Order + OrderLines (snapshot)
                                    ◄───────┘ { orderId, total, availableMethods, expiresAt }

Buyer ─POST /payments/razorpay/orders ─► PaymentController
        body: PaymentRequest                │ Idempotency-Key required
        header: Idempotency-Key             │ replay? → stored response, no provider call
                                            ▼
                                      PaymentService
                                            │ load order by (orderId, userId)  → 404 if foreign
                                            │ CHARGE = order.total   (request.amount ignored)
                                            │ write Payment row  status=created   ← before provider
                                            ▼
                                      RazorpayAdapter ──► provider
                                            │ store gatewayReference
                                            ▼
                                      store idempotent response
                                    ◄─── provider-native payload

Buyer ─(hosted window / redirect / 3DS)─► provider ──► user pays

Provider ─POST /webhooks/razorpay ─────► verify signature over RAW body   ← FR-5.32
                                            │ dedupe by event id
                                            │ amount + currency must match  ← FR-5.36
                                            ▼
                                   ┌────── ONE TRANSACTION ──────┐
                                   │ assert legal transition      │
                                   │ payment → succeeded          │
                                   │ order   → paid               │
                                   │ upsert Entitlement per line  │
                                   │ allocate receipt number      │
                                   │ insert Receipt               │
                                   │ append PaymentEvent          │
                                   │ clear the cart               │
                                   └──────────────────────────────┘
                                            │ after commit (never inside)
                                            ├─► enqueue receipt PDF → S3
                                            └─► enqueue receipt email

Buyer ─GET /payments/razorpay/orders/:id ─► polling sees `paid`
Buyer ─GET /prompts/:id/full ─────────────► entitlement row exists → 200 { id, promptText }
```

Three properties of this diagram are the whole design:

- **The charge amount is read from the order, not the request.** That single line
  is BRL-2.
- **The `Payment` row is written before the provider is called.** A crash between
  the two leaves a `created` payment that reconciliation will resolve, rather than
  a charge with no local record.
- **Settlement, entitlement and receipt are one transaction.** There is no window
  in which money has moved and the buyer owns nothing.

### 5.4 Redirect survival

The frontend already persists an in-flight payment (`pending-payment.ts`) and the
cart half of it (`pending-order.ts`) to `sessionStorage`. The backend's part is
simply to be stateless about it: the returning client polls the same payment id
and the same order, and idempotency plus the state machine make a duplicate
attempt impossible. **No server-side session state is needed for redirect
survival** — which is why the design tolerates any container answering the return.

### 5.5 Reconciliation (the safety net)

Every 15 minutes, a job takes non-terminal payments older than 10 minutes, fetches
authoritative state from the provider, and applies legal transitions through the
same state machine and the same settlement transaction as the webhook path. A
missed webhook therefore costs latency, not correctness. Payments still
non-terminal at 24 hours are failed with `expired_unsettled` and alerted.

---

## 6. Data architecture

### 6.1 Store selection

| Store | Holds | Why |
|---|---|---|
| **Neon PostgreSQL** | everything transactional: users, prompts, carts, orders, payments, events, entitlements, receipts | Relational integrity, real transactions, unique constraints doing real work, full-text search built in |
| **Redis** | rate limits, hot catalogue cache, distributed locks, OTP, idempotency fast path | Speed. **Never a source of truth for money** (SRS NFR-2.4) |
| **S3** | receipt PDFs | Cheap, durable, versioned, lifecycle-managed 7-year archive |

**Why Neon.** Serverless Postgres with branch-per-environment, so a preview
deployment gets a real database copy in seconds and CI runs migrations against a
throwaway branch. The cost is connection handling: Neon's pooled endpoint plus a
bounded Prisma pool is mandatory, not optional (DevOps §6.2).

**Why not MongoDB.** Entitlement uniqueness, receipt sequences and settlement
atomicity are exactly the guarantees a relational engine gives for free and a
document store makes the application's problem.

### 6.2 Constraints that carry business rules

The schema is written so that violating a business rule is a database error, not
a code review finding:

| Constraint | Enforces |
|---|---|
| `UNIQUE (userId, promptId)` on `Entitlement` | One grant per user per prompt — replayed webhooks cannot duplicate (BRL-1, FR-6.8) |
| `UNIQUE (paymentId)` on `Receipt` | Exactly one receipt per payment (BRL-7) |
| `UNIQUE (number)` on `Receipt` + Postgres sequence | Numbers never collide, never reused (BRL-8) |
| `UNIQUE (gateway, eventId)` on `WebhookEvent` | Webhook replay is a no-op (FR-5.33) |
| `UNIQUE (key)` on `IdempotencyRecord` | At most one charge per key (BRL-9) |
| Partial `UNIQUE (orderId) WHERE status NOT IN (terminal)` on `Payment` | One live attempt per order (FR-5.23) |
| `CHECK (amountMinor >= 0)`, all money `Int` | Integer money, never negative (BRL-3) |
| `UNIQUE (provider, providerAccountId)` on `AuthIdentity` | One Google account maps to one user (FR-4.10) |

Full DDL in [LLD §3](./LLD.md#3-data-model).

### 6.3 Search

PostgreSQL full-text search with a stored, generated `tsvector`:

- weight **A** — title
- weight **B** — creator, category
- weight **C** — `previewText`
- weight **D** — `promptText`

A GIN index over that column serves FR-1.11 and FR-1.13. Including `promptText` at
the lowest weight is what lets a buyer find a prompt by what it actually says —
the frontend's own comment calls this out as the server's job — while FR-1.12
forbids returning any snippet, so the index reveals *that* a match exists, never
*what* matched.

Elasticsearch is explicitly not adopted in Phase 1: a catalogue of this size does
not justify a second stateful system, and Postgres FTS has a clean upgrade path.

---

## 7. Security architecture

### 7.1 Defence in depth around the paywall

| Layer | Control |
|---|---|
| Query | `promptText` is not in the default select for any listing query |
| Type | `Listing` type has no such field; a leak is a compile error |
| Route | One route returns it, and it is authenticated |
| Data | Entitlement row read on every call, no cache |
| Transport | `Cache-Control: private, no-store` — no CDN or shared cache may hold it |
| Rate | 60/min/user, to blunt bulk extraction from a stolen session |
| Log | Redaction filter drops the field before anything is written |
| Test | Suite asserting 403 for a non-owner and absence of the field in every other response |

### 7.2 Authentication design

```
 Access token   JWT RS256, 15 min, memory-only in the SPA
                claims: sub, sid, role, iat, exp, iss, aud
                deliberately NO entitlements — ownership is a database read,
                never a token claim, or a refund/revocation could not take effect

 Refresh token  opaque ≥256-bit, httpOnly + Secure + SameSite=Lax cookie, 30 days
                stored hashed, rotated on every use, grouped into a family
                reuse of a rotated token ⇒ revoke the whole family (FR-4.19)
```

This matches the frontend exactly: it holds the access token in memory, sends
`withCredentials`, and retries once through `/auth/refresh` on a 401 with a shared
in-flight promise so concurrent 401s do not stampede.

### 7.3 Webhook trust

Raw body preserved before JSON parsing → provider signature verified → event id
deduplicated → amount and currency cross-checked against our record → only then a
transition. A mismatch is recorded and alerted, never settled (FR-5.36).

### 7.4 PCI posture

SAQ A. No card data path exists through this system: providers collect
credentials in their own fields or their own windows, and the backend sees only
tokens, ids and statuses. Secret keys live in Secrets Manager and are used only
for outbound provider calls and signature verification.

---

## 8. Error architecture

One taxonomy, aligned to the frontend's `ErrorKind` so `mapHttpError` classifies
every failure without a special case:

| Backend class | HTTP | Frontend `ErrorKind` | Retryable by client |
|---|---|---|---|
| `ValidationError` | 400 | `validation` | no |
| `UnauthorizedError` | 401 | `unauthorized` | via refresh, once |
| `ForbiddenError` | 403 | `forbidden` | no |
| `NotFoundError` | 404 | `not_found` | no |
| `ConflictError` | 409 | `validation` | no |
| `UnprocessableError` | 422 | `validation` | no |
| `RateLimitError` | 429 | `rate_limited` | after `Retry-After` |
| `GatewayDeclinedError` | 402 | `gateway_declined` | no |
| `GatewayUnavailableError` | 503 | `gateway_unavailable` | yes |
| `InternalError` | 500 | `server` | no |

Every error carries the request id, so a support ticket quoting one id can be
traced end to end through client logs, API logs and provider dashboards.

---

## 9. Deployment view

```
Route 53 ──► CloudFront ──► S3            (payments-web static SPA)
        └──► ALB (TLS, WAF) ──► ECS Fargate service, 2+ tasks, multi-AZ
                                    │
                     ┌──────────────┼──────────────┬──────────────┐
                     ▼              ▼              ▼              ▼
                Neon Postgres   ElastiCache    S3 receipts   Secrets Manager
                (pooled)          Redis
                     ▲
                     │
              ECS scheduled tasks: reconciliation (15 min),
              cart expiry (daily), receipt PDF worker
```

Blue/green via ECS deployment circuit breaker with automatic rollback. Migrations
run as a one-off ECS task **before** the new task set takes traffic, and must be
backward compatible with the outgoing version (expand/contract). Full detail in
[DevOps](./DEVOPS.md).

---

## 10. Technology decisions

| Decision | Chosen | Rejected | Why |
|---|---|---|---|
| Runtime | Node 20 LTS + TypeScript strict | Deno, Bun | Provider SDK maturity; matches the frontend's language so domain types and Zod schemas are shared, not re-described |
| Framework | Express 4 | NestJS, Fastify | Explicit and unopinionated; the layering here is enforced by lint rather than inherited from a framework. Fastify is faster but the bottleneck is Postgres and provider latency, not the router. |
| ORM | Prisma | TypeORM, Drizzle, raw SQL | Typed client, first-class migrations, excellent Neon support; `select` projections make the `promptText` exclusion explicit and reviewable |
| Database | Neon PostgreSQL 16 | RDS, MongoDB | Serverless scaling, branch-per-environment, real transactions and constraints |
| Cache/limits | Redis 7 | in-process | Horizontal scaling requires shared limits and locks |
| Validation | Zod | Joi, class-validator | Same library and often the same schema text as the frontend; generates the OpenAPI document so it cannot drift |
| Auth | Own JWT + rotating refresh | Auth0, Cognito | Only two methods are needed; the frontend's refresh contract already exists and a hosted provider would not fit it without client changes |
| PDF | Server-side generation, S3 archive | Client-side only | A financial record must be reproducible without a browser (FR-7.11) |
| Queue | Redis-backed (BullMQ) | SQS, Kafka | Only for post-commit side effects — PDFs and email. Nothing on the money path depends on it. |
| Testing | Vitest + Supertest + Testcontainers | Jest | Same runner as the frontend; real Postgres in tests, no mocked persistence |

---

## 11. Scalability and capacity

**Read/write ratio is roughly 100:1.** The gallery dominates traffic; checkout is
rare and expensive. The design follows that shape:

| Concern | Approach |
|---|---|
| Gallery | Cacheable at the edge, ETag-driven 304s, Redis cache for hot pages, GIN-indexed search |
| Detail | Same, plus per-id Redis cache with catalogue-change invalidation |
| Checkout / payments | Never cached; correctness over throughput |
| Scaling trigger | ECS target-tracking on CPU 60% and ALB request count |
| Database | Neon autoscaling; read replica for catalogue when the gallery p95 approaches NFR-1.1 |
| Connection ceiling | Pooled endpoint; `connection_limit` per task set below Neon's cap so a scale-out event cannot exhaust connections |
| First bottleneck expected | Neon connection count, not CPU — hence the pooler is in the design from day one |

---

## 12. Alignment with the existing frontend

| Frontend fact | Backend consequence |
|---|---|
| Calls `/prompts`, `/prompts/:id`, `/prompts/:id/full` | Same paths under `/api/v1` |
| Calls `/payments/<gateway>/…` with provider-native expectations | Four endpoint groups shaped to match `src/test/msw/handlers.ts` exactly |
| Calls `POST /auth/refresh` with a null body and `withCredentials` | Refresh accepts an empty body and reads the cookie |
| Sends `Authorization: Bearer` and `X-Request-Id` | Both honoured; the request id flows into logs and error bodies |
| Zod-parses every response at the boundary | Responses are contract-tested against the frontend's own schemas in CI (SRS §7.3) |
| Mints an `Idempotency-Key` per attempt | Required by every payment-creating endpoint |
| Expects a bare array from `/prompts` | **Changes** to a paginated envelope — coordinated change CC-1 |
| Mints `orderId` client-side with `crypto.randomUUID()` | **Changes** to a server order id from `/checkout/session` — CC-2, and the change that makes server pricing possible |
| Keeps library/orders/receipts in Zustand | **Changes** to API reads — CC-3 |
| Mints receipt numbers client-side | **Changes** to server-issued numbers — CC-4 |

The four changes are specified precisely, with the exact files and diffs, in
[API §12](./API.md#12-coordinated-frontend-changes). Everything else about the
frontend stays as it is.

---

## 13. Risks and mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Neon connection exhaustion at scale-out | Medium | High | Pooled endpoint, bounded per-task pool, alert at 70% |
| Webhook delivery failure | Medium | High | Reconciliation job makes webhooks an optimisation, not a dependency |
| Provider API change | Low | High | Adapters isolate it; contract tests against sandboxes run nightly |
| `promptText` leak through a new endpoint | Low | Critical | Type-level exclusion + a test asserting the field's absence across every response in the suite |
| Cold-start latency on scale-out | Medium | Low | Minimum 2 warm tasks; ECS scales before saturation |
| Clock skew breaking token validation | Low | Medium | 60-second leeway on `exp`/`iat`; NTP on hosts |
| Receipt sequence contention | Low | Low | Postgres sequence, not `SELECT count(*)` — no lock, gaps tolerated by design |
