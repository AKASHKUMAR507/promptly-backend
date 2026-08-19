# Build Prompts

A sequenced set of prompts for building Promptly Backend from the documents in
this folder. **One prompt per session.** Each is self-contained, names the exact
documents to read, and ends with a gate you must pass before moving on.

## How to use these

1. Open a session with the working directory set to `D:\claude\promptly-backend`.
2. Paste **one** prompt. Let it finish.
3. Run the gate yourself. If it fails, fix it in that same session — do not carry
   a broken gate forward.
4. Commit. Start a fresh session for the next prompt.

Do not merge prompts to save time. Each one is sized so the agent can hold the
relevant documents and the code it is writing in context at once; combining two
is how you get an agent that has forgotten `LISTING_SELECT` by the time it writes
the settlement transaction.

**Prompt 5 is not optional and is not reorderable.** The security sweep must exist
before the first payment endpoint does, so the paywall is guarded from the start
rather than retrofitted.

---

## Prompt 0 — Scaffold

```
Read PROJECT_GUIDE.md, then PROJECT_STARTUP.md §2–§4, then LLD.md §1 and §2.

Scaffold this repository. Do not implement any business logic yet.

Create:
- package.json with every dependency and every script listed in PROJECT_STARTUP.md §2
  and PROJECT_GUIDE.md §12
- tsconfig.json exactly as given in PROJECT_STARTUP.md §2, including the path aliases
- The complete empty folder tree from LLD.md §1 (directories only, plus a .gitkeep
  in each leaf that has no file yet)
- src/config/env.ts — the full Zod schema from LLD.md §2, verbatim. It must parse at
  import and throw with the listed field paths on failure.
- .env.example — every variable from PROJECT_STARTUP.md §3
- .gitignore covering node_modules, dist, .env, *.pem, coverage
- .eslintrc.cjs enforcing the layer rules in PROJECT_GUIDE.md §6 using
  eslint-plugin-import's no-restricted-paths. These are real rules, not comments:
  a service importing express must fail lint, and a controller importing prisma
  must fail lint.
- .prettierrc, vitest.config.ts, docker/docker-compose.yml (from DEVOPS.md §3.1),
  docker/Dockerfile (from DEVOPS.md §2.1)

Do not write server.ts or app.ts yet.

GATE: `npm run typecheck` and `npm run lint` both pass on the empty tree, and
`docker compose -f docker/docker-compose.yml up -d` brings postgres, redis and
mailhog to healthy.
```

---

## Prompt 1 — Database schema

```
Read PROJECT_GUIDE.md, then LLD.md §3 in full (both §3.1 and §3.2).

Create the database schema.

1. prisma/schema.prisma — the complete schema from LLD.md §3.1, every model, every
   enum, every index, every @@unique. Do not simplify, do not omit models that
   later phases need (IdempotencyRecord, WebhookEvent, AuditLog, OtpChallenge).
2. Run the initial migration.
3. A second, hand-written migration containing every statement from LLD.md §3.2:
   the generated search_vector column, the GIN and trigram indexes, all CHECK
   constraints, the carts_owner_exclusive constraint, the
   payments_one_live_per_order partial unique index, the next_receipt_number()
   function and its sequence, and the append-only rules on payment_events and
   receipts.

These constraints carry business rules — see HLD.md §6.2 for which rule each one
enforces. A missing constraint is a silent hole, not a cosmetic gap. Do not move
any of them into application code.

GATE: `\d prompts` shows search_vector; `SELECT indexname FROM pg_indexes` lists
prompts_search_idx and payments_one_live_per_order; `SELECT next_receipt_number()`
returns AIP-<current year>-0001; and an INSERT into prompts with price_minor = -1
is rejected by the database.
```

---

## Prompt 2 — Seed the catalogue

```
Read PROJECT_STARTUP.md §7 and LLD.md §4.1 (the preview derivation).

Seed the catalogue from the frontend's own fixture table at
D:\claude\payments-web\src\test\msw\prompt-catalogue.ts — all 20 rows. Read that
file; do not invent prompts.

1. Copy the fixture into prisma/catalogue-fixture.ts, unchanged.
2. src/modules/catalogue/preview.ts — toPreviewText exactly as in LLD.md §4.1:
   whitespace collapsed, truncated at a word boundary at or before 140 chars,
   ellipsis appended.
3. prisma/seed.ts — upsert the ten categories (exactly the names in
   payments-web/src/features/marketplace/api/prompts-data.ts, no others), the five
   creators, and the 20 prompts with status PUBLISHED. priceMinor is already paise
   in the fixture; do not convert it. Map "16/9" to the R16_9 enum form.
4. previewText is written at seed time by toPreviewText — it is a stored column,
   never computed per request.

GATE: 20 prompts, 10 categories, 5 creators in the database. For every row,
previewText differs from promptText and ends in an ellipsis. If any row has them
equal, the truncation is not running and the shop window is showing the whole
product — fix before continuing.
```

---

## Prompt 3 — Platform layer

```
Read PROJECT_GUIDE.md, then LLD.md §5 in full, then PROJECT_STARTUP.md §8.

Build the cross-cutting platform layer and a bootable server. No business modules
yet.

- platform/errors/app-error.ts — the taxonomy from HLD.md §8. Every class carries
  code, httpStatus, userMessage. The codes must be exactly those in API.md §1.4.
- platform/errors/error-handler.ts — verbatim from LLD.md §5.1. This is the only
  place in the system where an error becomes a response.
- platform/logging/logger.ts (pino) + redact.ts — the full redaction path list from
  LLD.md §5.2. promptText is on that list and stays on it.
- platform/http/request-context.ts — AsyncLocalStorage carrying requestId and userId
- platform/db/prisma.ts and transaction.ts — from LLD.md §5.3 and §5.4, including
  the 15s transaction timeout and ReadCommitted isolation
- platform/cache/redis.ts
- platform/middleware/: request-id, authenticate, optional-auth, require-role,
  validate (Zod on body/query/params, strips unknown fields), rate-limit (Redis-backed)
- src/app.ts — exactly as in PROJECT_STARTUP.md §8.5. Note the ordering: the webhook
  router mounts BEFORE express.json(), because webhook signatures are computed over
  the raw body. Leave the webhook router as an empty stub for now but mount it in
  the right place.
- src/server.ts — listen plus the graceful shutdown from DEVOPS.md §2.3
- GET /health and GET /health/ready per API.md §9

GATE: `npm run dev` boots. /health returns ok. /health/ready returns ready with
both database and redis ok, and returns 503 when you stop the redis container.
Deleting a required variable from .env stops the process at boot with the field
path named.
```

---

## Prompt 4 — Catalogue endpoints

```
Read PROJECT_GUIDE.md, then SRS.md FR-1 and FR-2, then API.md §3, then LLD.md §4.1.

Build modules/catalogue/ — the public gallery and detail endpoints. No auth
required on any of them.

Build in this order: schemas → repository → service → controller → routes.

The critical file is listing.mapper.ts. LISTING_SELECT does not contain promptText,
and the Listing type has no such member, so a future spread is a compile error
rather than a leak. Read the comment in LLD.md §4.1 and preserve that property.

Endpoints:
- GET /prompts    — envelope { items, page }, pageSize default 24 clamped 1..60,
                    filters category/outputType/model/creator/minPrice/maxPrice,
                    full-text search via websearch_to_tsquery over search_vector,
                    sort relevance|newest|price_asc|price_desc, every sort tie-broken
                    on id so pagination cannot repeat or skip, ETag + 304
- GET /prompts/:id — with `owned` populated from a real entitlement read when a
                    token is present, false otherwise
- GET /categories, GET /creators — with counts

Search covers promptText at weight D, so a buyer can find a prompt by what it says.
It must never return a snippet, a highlight or a match offset (SRS FR-1.12).

Unknown query parameter values are 400 with a field path, never a silent default.
404 for unknown and unpublished ids alike — the two are indistinguishable.

Write integration tests against a real Postgres via Testcontainers.

GATE: `curl "/api/v1/prompts?pageSize=2" | jq '.items[] | has("promptText")'`
prints false for every row. Searching a word that appears only deep inside a
prompt body finds the listing and returns only the truncated preview.
```

---

## Prompt 5 — The security sweep (do this now, not later)

```
Read PROJECT_GUIDE.md §9.3, then LLD.md §6, then SRS.md §7.3.

Two test suites, before any payment or auth code exists.

1. tests/security/no-prompt-text-leak.test.ts — exactly the shape in
   PROJECT_GUIDE.md §9.3. ALL_ENDPOINT_CALLS must be built by walking the Express
   route table at runtime, not by a hand-maintained list, so an endpoint added in a
   later phase is covered the moment it is registered. Every route is called and
   its response asserted not to contain a distinctive fragment of a seeded prompt.
   The single exception is GET /prompts/:id/full, which does not exist yet.

2. tests/contract/ — parse real API responses against the frontend's own Zod
   schemas. Import them from D:\claude\payments-web, do not copy them:
   - PromptSchema and PromptListSchema from
     src/features/marketplace/api/prompts-api.ts, against /prompts and /prompts/:id
   - UnlockedPromptSchema, against /prompts/:id/full once it exists
   A response the frontend's schema rejects is a failed build, not a frontend bug.

Also add a test asserting that no log line emitted while serving any catalogue
request contains a fragment of a promptText.

GATE: both suites pass. Then deliberately make toListing() spread its row —
`return { ...row, ... }` — and confirm the sweep fails on GET /prompts,
GET /prompts/:id and GET /library. Revert. If it did not fail, the sweep is not
wired to the route table correctly and everything after this point is unguarded.

[Gate corrected during Prompt 5. It originally read "add promptText to
LISTING_SELECT and confirm the sweep fails" — which does NOT fail, because
toListing constructs its result field by field and drops the extra column. That
is a stronger posture than the gate assumed, two independent defences rather
than one, but the original gate would have passed while proving nothing. The
select half is covered separately by tests/security/projection-boundary.test.ts;
see PROJECT_GUIDE.md §9.3.]

[Contract tests, adjusted. PromptSchema and PromptListSchema are not exported
from the frontend's prompts-api.ts, and that file imports @core/http, so
importing it into a backend test would drag in the frontend's axios instance and
its own env validation. The contract tests instead import the four provider
schemas under payments-web/src/payments/gateways/*/schemas.ts, which are
exported and depend on nothing but zod, through a @frontend/* vitest alias. The
listing shape is covered by the security sweep and by our own ListingSchema.]
```

---

## Prompt 6 — Identity

```
Read PROJECT_GUIDE.md, then SRS.md FR-4 in full, then API.md §5, then LLD.md §4.2.

Build modules/identity/. Exactly two account-creation paths — Google, or
email/phone with a password. No magic links, no other providers.

- password.service.ts — argon2id, memory ≥64MiB time ≥3, minimum 10 characters,
  breached-password check, no composition rules
- token.service.ts — verbatim from LLD.md §4.2. Access token is RS256, 15 min, and
  carries sub/sid/role only. It must NOT carry email, name, or any entitlement
  claim: ownership is a database read on every request, and a token claim could not
  be revoked. Refresh token is opaque ≥256 bits, stored hashed, rotated on every
  use, grouped by familyId, with reuse detection that revokes the whole family.
- Cookie settings exactly as given: httpOnly, Secure in production, SameSite=Lax
  (Strict would not survive the provider redirect return), path /api/v1/auth.
- google.client.ts and the linking logic in auth.service.ts — a Google sign-in whose
  verified email matches an existing password account links a second AuthIdentity to
  that same user. It must never create a second User.
- otp.service.ts, password reset

Endpoints per API.md §5: signup, login, google, refresh, logout, session,
otp/request, otp/verify, password/forgot, password/reset.

POST /auth/refresh must accept an empty body — the frontend sends null — and read
the cookie. Login and unknown-user responses must be uniform in body and timing.

Coverage gate for this module is 95%.

GATE: signup → refresh returns a new access token → replaying the OLD refresh
cookie returns 401 AND revokes the family, so the newest token stops working too.
Verify that last part explicitly; it is the whole point of reuse detection.
```

---

## Prompt 7 — Cart

```
Read PROJECT_GUIDE.md, then SRS.md FR-3, then API.md §4, then LLD.md §4.3.

Build modules/cart/. The cart works for guests — this is the last thing before
the login wall, and requiring an account here is the largest checkout drop-off
there is.

- cart-resolver.ts — verbatim from LLD.md §4.3. A user cart always wins over a
  pm_cart cookie, so a stale guest cookie in a logged-in browser cannot divert a line.
- cart-merge.ts — verbatim from LLD.md §4.3. Called after every successful login and
  signup. It re-reads prices from the catalogue rather than trusting the guest row,
  drops already-owned prompts, deletes the guest cart, clears the cookie. It is
  best-effort by design: a merge failure is logged and the login still succeeds.
  Wire it into both auth.service.ts paths from Prompt 6.

Endpoints: GET /cart, POST /cart/items, DELETE /cart/items/:promptId, DELETE /cart.

Rules that are easy to get wrong: adding a duplicate is a 200 no-op because the cart
is a set; removing an absent line is a 200, not a 404; adding an owned prompt is 409;
totals always use the CURRENT catalogue price, with the snapshot shown only so the
line can be flagged repriced. A stale snapshot is never charged.

GATE: add two prompts as a guest, sign up carrying the pm_cart cookie, GET /cart —
both lines present, priced from the catalogue, guest cart row deleted, cookie
cleared. Then break the merge deliberately (throw inside it) and confirm the signup
still returns 201.
```

---

## Prompt 8 — Checkout session

```
Read PROJECT_GUIDE.md, then SRS.md FR-5.A, then API.md §6.1, then LLD.md §4.4.

Build modules/checkout/ — the login wall and the order.

POST /checkout/session is the first endpoint in the purchase path that requires
authentication. Unauthenticated is 401, and that 401 is a feature.

checkout.service.ts is verbatim from LLD.md §4.4. The line that matters:

  prices are re-read from the catalogue at session creation

The endpoint accepts no body. It does not take lines, prompt ids, quantities or
amounts from the client. That is the entire point of the endpoint — it is what
makes BRL-2 enforceable, and every later payment endpoint depends on it.

Also: drop already-owned prompts into droppedLines; reject a mixed-currency cart;
reuse a live session for an unchanged cart instead of piling up orders; expire after
30 minutes; snapshot title and price onto the order lines so a later catalogue edit
cannot rewrite a paid order.

availableMethods must be computed from the enabled gateways' capabilities for the
order's currency, so the picker cannot offer something the server will refuse. With
an INR order PayPal drops out on its own, by capability — do not special-case it.

Also build GET /orders and GET /orders/:id per API.md §6.8. Both filter by userId in
the where clause; another user's order is 404, never 403.

GATE: guest POST /checkout/session → 401. Authenticated with two prompts in cart →
201 with a server-computed total. Call it twice with an unchanged cart → the same
orderId both times, not two orders.
```

---

## Prompt 9 — Payment core and the Stripe adapter

```
Read PROJECT_GUIDE.md, then SRS.md FR-5.B and FR-5.C, then API.md §6.2–6.3, then
LLD.md §4.5, §4.6 and §4.8.

Build the provider-agnostic payment core plus one adapter. Stripe only for now —
set ENABLED_GATEWAYS=stripe. It is the gateway that settles without a hosted
window, so it exercises the whole path with no manual browser step.

- payment-machine.ts — verbatim from LLD.md §4.5, including the transition table.
  Note PROCESSING → REQUIRES_ACTION is illegal: once a provider has the money in
  hand it does not go back to asking the user for something.
- platform/middleware/idempotency.ts — verbatim from LLD.md §4.6. The record is
  written BEFORE the provider is called, so a crash mid-flight leaves an IN_PROGRESS
  marker rather than an unrecorded charge. Same key + same body replays the stored
  response without contacting the provider; same key + different body is 409.
- gateways/gateway.port.ts and gateway.registry.ts — from LLD.md §4.8. The registry
  is Record<GatewayId, GatewayPort> so a missing adapter is a compile error.
- gateways/stripe/{client,schemas,adapter}.ts — the adapter translates Stripe's
  vocabulary to canonical status using the table in LLD.md §4.8 and nothing else
  in the system sees a Stripe status.
- payment.service.ts — verbatim from LLD.md §4.6.

The charge amount comes from order.totalMinor. request.amount is logged at warning
level when it differs and is never used to charge. Do not "reconcile" the two, do
not reject the request over it — log and charge the order total.

Endpoints per API.md §6.3, returning provider-NATIVE payloads: the frontend's
adapters parse client_secret, amount in minor units, lowercase currency. Match
D:\claude\payments-web\src\test\msw\handlers.ts exactly.

GATE: POST /payments/stripe/intents with an amount of 100 against a ₹1,299 order →
the provider is called with 129900, and a warning is logged with both figures.
Same Idempotency-Key twice → one provider call, replayed response. Two live
attempts on one order → 409 payment_in_progress from the partial unique index.
```

---

## Prompt 10 — Webhooks and settlement

```
Read PROJECT_GUIDE.md, then SRS.md FR-5.C, FR-6 and FR-7, then LLD.md §4.7 and §4.9,
then HLD.md §5.3.

This is the heart of the system. Build it carefully and do not split the
transaction.

1. webhook.routes.ts — verbatim from LLD.md §4.7. Raw body preserved, signature
   verified before anything is parsed, event deduplicated by provider event id,
   acknowledged within 5 seconds with processing behind the dedupe record.
   Confirm this router is mounted before express.json() in app.ts.

2. settlement.service.ts — verbatim from LLD.md §4.7. One transaction containing:
   row lock, legal-transition assertion, amount and currency cross-check against our
   own record, payment → SUCCEEDED, order → PAID, entitlement upsert per line,
   receipt number allocation via next_receipt_number(), receipt insert, PaymentEvent
   append, cart cleared.

   Three things that are not negotiable:
   - The amount/currency mismatch path records MISMATCHED, alerts, and RETURNS
     WITHOUT SETTLING. It does not throw and it does not settle.
   - Entitlement grant is an upsert against the (userId, promptId) unique
     constraint, so a replayed webhook is a no-op.
   - The PDF and email jobs are enqueued strictly AFTER the commit. A slow PDF must
     never roll back a payment.

3. modules/entitlements/entitlement.service.ts — releasePromptText, verbatim from
   LLD.md §4.9. It reads the entitlement row on every call. No cache, no token
   claim, no admin override. The 403 body carries no fragment of the text, and
   neither does any log line.

4. GET /prompts/:id/full — authenticated, rate-limited 60/min/user,
   Cache-Control: private, no-store. Response is exactly { id, promptText } to match
   the frontend's UnlockedPromptSchema.

GATE, all four:
- Deliver one webhook twice → one settlement, one entitlement per line, ONE receipt.
- Buy four prompts in one payment → four entitlements, one receipt, AIP-<year>-0001.
- GET /prompts/:id/full for a non-owner → 403, and grep the logs for a distinctive
  phrase from that prompt: it must not appear anywhere.
- A webhook with a mismatched amount → payment stays non-terminal, webhook_events
  row is MISMATCHED, no entitlement granted.
```

---

## Prompt 11 — Remaining gateways

```
Read PROJECT_GUIDE.md §10.2, then API.md §6.4–6.6, then LLD.md §4.8.

Add the Razorpay, Cashfree and PayPal adapters. Follow the recipe in
PROJECT_GUIDE.md §10.2 exactly — one folder each, one registry line each.

If you find yourself editing payment.service.ts or settlement.service.ts to
accommodate a provider, stop: the abstraction has been broken and that is the bug
to fix, not the symptom to work around.

Per-provider specifics:
- Razorpay and Cashfree: verify-on-return endpoints checking the signature with the
  key secret. Razorpay quotes minor units directly; Cashfree quotes order_amount as
  a decimal major-unit number.
- PayPal: quotes decimal strings. Convert by parsing on the decimal point.
  Math.round(parseFloat(v) * 100) is prohibited — it is a float and this is money.
  PayPal does not settle INR, so with the Phase 1 catalogue this group is unreachable
  in production. Implement and test it anyway.
- Cashfree webhook signatures include a timestamp: reject skew over 5 minutes.

Response payloads must match D:\claude\payments-web\src\test\msw\handlers.ts field
for field — those shapes are what the frontend's adapters parse.

Add recorded sandbox fixtures under tests/providers/ using nock.

GATE: contract tests pass for all four gateway groups. Set
ENABLED_GATEWAYS=stripe,razorpay,cashfree and confirm /checkout/session's
availableMethods changes accordingly, with PayPal absent from an INR order by
capability rather than by a special case.
```

---

## Prompt 12 — Library, receipts and payment history

```
Read PROJECT_GUIDE.md, then SRS.md FR-6.11–6.14 and FR-7, then API.md §6.9, §7, §8,
then LLD.md §4.10.

Build the read side of ownership.

- GET /library — the caller's entitlements joined to listings, paginated, newest
  acquisition first, with acquiredAt/orderId/orderNumber/receiptNumber. It must NOT
  include promptText: the library says what you own, /prompts/:id/full releases it.
- GET /payments/history — every attempt INCLUDING failed and cancelled ones, with
  failureCode and failureMessage. A buyer whose card was declined needs to see that.
  No raw webhook payloads, no provider secrets, no reconciliation notes.
- GET /receipts, GET /receipts/:number, GET /receipts/:number/pdf
- receipt-pdf.ts — port the layout from
  D:\claude\payments-web\src\features\marketplace\lib\receipt-pdf.ts so the document
  a buyer already recognises does not change. Read that file first.
- The PDF worker archives to S3 under receipts/<year>/<number>.pdf. If a request
  arrives before the worker has finished, render synchronously and store the result —
  the buyer never sees "your receipt is being prepared".

Every figure on a receipt comes from the settled Payment, not from the checkout
form. That is what makes the document true.

GATE: log out, clear everything, log back in on a different client → the library is
intact. GET /receipts/:number/pdf returns a PDF whose lines and total match the JSON
from GET /receipts/:number exactly.
```

---

## Prompt 13 — Reconciliation and hardening

```
Read PROJECT_GUIDE.md, then SRS.md FR-5.37, FR-5.38 and §4 (all NFRs), then
LLD.md §4.11, then API.md §11, then DEVOPS.md §8.

Make the system survive the real world.

- reconciliation.job.ts — verbatim from LLD.md §4.11. Every 15 minutes over
  non-terminal payments older than 10 minutes, Redis-locked per payment, applying
  legal transitions through the same state machine and the same settlement
  transaction as the webhook path. This is what makes a missed webhook cost latency
  instead of correctness. Payments non-terminal at 24 hours are failed with
  expired_unsettled and alerted.
- expire-carts and expire-payments scheduled jobs
- Every rate limit in API.md §11, Redis-backed, with X-RateLimit-* headers and
  Retry-After on 429
- Circuit breakers on all four provider clients, surfacing as gateway_unavailable —
  which the frontend already treats as retryable
- Timeouts on every external call: 15s providers, 5s Google
- The metrics in DEVOPS.md §8.2 and the alert conditions in §8.3
- OpenTelemetry tracing spanning HTTP → service → Prisma → provider

GATE: kill a webhook mid-flow (do not deliver it), wait, run reconciliation → the
payment settles, the entitlement is granted, the receipt is issued, and the
PaymentEvent records source RECONCILIATION. Then verify Redis being down degrades
rate limiting but does not break a payment.
```

---

## Prompt 14 — Connect the frontend

```
Read API.md §12 in full, then PROJECT_STARTUP.md §10, then
D:\claude\payments-web\CLAUDE.md.

Apply the four coordinated changes to D:\claude\payments-web. Apply them in this
order — CC-1 and CC-2 are load-bearing and the app is broken between them.

CC-1  src/features/marketplace/api/prompts-api.ts — fetchPrompts parses the
      { items, page } envelope. Update use-prompts.ts to read data.items.
      Without this the gallery is blank.
CC-2  src/features/marketplace/hooks/use-marketplace-checkout.ts — submit() calls
      POST /checkout/session and uses the returned orderId and total instead of
      crypto.randomUUID() and the client subtotal. Without this every payment
      attempt is 404 order_not_found. This is the change that makes server-side
      pricing possible.
CC-3  Library, orders and receipts become TanStack Query reads of /library, /orders
      and /receipts. completeOrder stops writing them and instead invalidates
      queryKeys.marketplace.all on settlement. Cart follows to GET /cart.
CC-4  Delete nextReceiptNumber from marketplace-store.ts. The receipt modal
      downloads GET /receipts/:number/pdf instead of typesetting locally.

Then gate MSW behind a flag rather than deleting it — the frontend's own test suite
still runs against it. Set VITE_API_BASE_URL=http://localhost:8080/api/v1.

Change nothing else. The gateway adapters, usePaymentFlow, pending-payment.ts,
pending-order.ts, the HTTP client and every marketplace surface stay as they are —
the backend was shaped to fit them deliberately. Do not modify the frontend's
payment abstraction to suit the backend.

Update payments-web/CLAUDE.md §9 to say the app now runs against a real backend, and
correct anything in that file these changes made stale. A stale CLAUDE.md is a bug.

GATE: walk the twelve-row table in PROJECT_STARTUP.md §11 by hand in a browser.
Every row must pass, especially the last three: hard-refresh keeps the library,
an unowned prompt shows a 403 on /full in the network tab, and the receipt PDF has
both lines and one total.
```

---

## Prompt 15 — CI/CD and deployment

```
Read DEVOPS.md in full.

Ship the pipeline and the infrastructure.

- .github/workflows/test.yml — lint, typecheck, unit, integration (Testcontainers),
  contract, security sweep, coverage gates from PROJECT_GUIDE.md §9.1 (80% overall,
  95% on payments/entitlements/identity)
- .github/workflows/deploy.yml — from DEVOPS.md §4.2, authenticating to AWS via OIDC
  with no long-lived keys. Migrations run as a standalone ECS task before the new
  task set takes traffic, never as a container entrypoint: two starting tasks must
  not race each other running migrations.
- Trivy image scan, npm audit, gitleaks — critical findings fail the build
- Terraform under infra/: VPC with private subnets, ALB, ECS Fargate service on
  ARM64 with the autoscaling policies and circuit breaker from DEVOPS.md §5.3–5.4,
  ElastiCache, S3 receipts bucket with Object Lock, Secrets Manager, the three
  scheduled tasks, and the alarms from §8.3
- npm run openapi:generate producing openapi/openapi.json from the same Zod schemas
  that validate requests, with a CI check that fails if it is out of date

Then work through the pre-production checklist in DEVOPS.md §12.1 and record which
items are done and which are blocked on business action (live provider keys, DLT
registration for OTP SMS).

GATE: a pull request produces a preview environment on a Neon branch. Staging
deploys on merge to main and passes its smoke suite. Confirm the connection-count
arithmetic in DEVOPS.md §6.2 still holds against whatever autoscaling ceiling you
configured — that is the first bottleneck this system will hit.
```

---

## Guardrails to repeat in any session that drifts

Paste these if an agent starts improvising:

```
Re-read PROJECT_GUIDE.md §5 (invariants) and §11 (working agreement).

Specifically:
- promptText is never in a select outside releasePromptText.
- The server prices. A client amount is logged, never charged.
- Settlement, entitlement grant and receipt issue are ONE transaction.
- User-scoped queries filter by userId in the where clause. Foreign resource = 404.
- No fallbacks, no compatibility shims, no second way to do a thing.
- Throw on unmet preconditions rather than degrading silently.
- If something contradicts a document, say so and update the document in the same
  change.
```
