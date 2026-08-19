# Progress

**Project:** Promptly Backend — API for the AI PROMPTS marketplace
**Last updated:** 2026-08-19 23:40 IST
**Build order:** [BUILD_PROMPTS.md](./BUILD_PROMPTS.md) · **Phase 13 of 16 complete**

---

## 1. What has been done

### The headline

**The entire purchase path is built, and it is wired for keys you do not have
yet.** A buyer can browse as a guest, fill a cart without an account, hit the
login wall at checkout, create an account, have their guest cart follow them in,
get an order priced by the server, pay, be settled by a webhook, and own the
prompt permanently with a receipt to show for it.

The only thing standing between that and real money is a Stripe key. When you
paste one into `.env` and restart, that flow runs against Stripe — no code
changes, no flags, no branches. Everything below is built to make that sentence
true.

### The launch catalogue is free

Every prompt carries one explicit key, `access`, which is either `FREE` or
`PAID`. It is not derived from the price and it cannot drift out of step with
it: a Postgres CHECK constraint (`prompts_access_price`) accepts a free row
only at price zero and a paid row only above zero, so the two halves are
incapable of disagreeing.

A **free** prompt releases its text to anybody who asks — no account, no cart,
no payment — and the frontend simply copies it to the clipboard. It also cannot
be bought: the cart refuses it with `422 prompt_is_free` rather than building a
zero-value order line. A **paid** prompt behaves exactly as it always did, and
not one line of the purchase path changed to make this true.

The paywall doctrine survives intact. `releasePromptText` is still the only
function in the codebase that selects `promptText`, and it still decides
before it selects: the access key is read by a query that does not mention the
guarded column, and the column is loaded only once the caller is allowed.

**All 20 seeded prompts are FREE.** `PAID` is the column default, so an
existing row keeps its paywall and a forgetful `INSERT` gets the guarded
behaviour, never the open one. Flipping the catalogue back to paid is an
`UPDATE` and a re-seed — every row still carries the price it would sell for.

### Documentation — complete, and now corrected

Nine documents at the top level. Three were corrected this session where the
code found them wrong; each correction is marked in place rather than quietly
rewritten.

| Document | Covers |
|---|---|
| [BRS.md](./BRS.md) | Business case, 15 business rules, delivery phases |
| [SRS.md](./SRS.md) | Every requirement, numbered and testable, with traceability |
| [HLD.md](./HLD.md) | Architecture, module decomposition, key flows |
| [LLD.md](./LLD.md) | File layout, full schema, algorithms — normative code |
| [API.md](./API.md) | Every endpoint with real bodies, errors, rate limits |
| [DEVOPS.md](./DEVOPS.md) | Docker, CI/CD, AWS, Neon, observability, runbooks |
| [PROJECT_GUIDE.md](./PROJECT_GUIDE.md) | How to work in this repo — read first, every session |
| [PROJECT_STARTUP.md](./PROJECT_STARTUP.md) | Empty folder → settled payment, with gates |
| [BUILD_PROMPTS.md](./BUILD_PROMPTS.md) | 16 sequenced build prompts |

### Code — phases 0 to 13 of 16

`typecheck`, `lint`, `build` and **49 tests** are all green (40 more on the
frontend).

| Phase | What was built | Verified by |
|---|---|---|
| **0 · Scaffold** | TypeScript strict, ESLint enforcing the layer rules as real build failures, Docker Compose, multi-stage Dockerfile | typecheck + lint clean; containers healthy |
| **1 · Schema** | 17 models plus a hand-written migration carrying the constraints that enforce business rules **in the database** | a negative price is rejected by Postgres; `payments_one_live_per_order` present; `next_receipt_number()` returns `AIP-2026-0001` |
| **2 · Seed** | The frontend's own 20-row catalogue, 10 categories, 5 creators, priced in paise | no seeded preview equals its prompt |
| **3 · Platform** | Error taxonomy, log redaction, request context, Prisma + Redis lifecycles, health and readiness | `/health` stays 200 while `/health/ready` returns 503 with Redis stopped |
| **4 · Catalogue** | Public gallery, detail, full-text search, filters, pagination, ETag | search finds a word that appears only deep inside a prompt body, and returns only the preview |
| **5 · Security sweep** | The route-table walk, plus a second suite on the projection boundary | see below — this one is worth reading |
| **6 · Identity** | Google **or** email/phone + password, argon2id, RS256 access tokens, refresh rotation with reuse detection, OTP, password reset | replaying a spent refresh token 401s **and kills the newest token too** |
| **7 · Cart** | Guest carts on an httpOnly cookie, merged into the account on login | two prompts added as a guest survive signup, priced from the catalogue |
| **8 · Checkout** | The login wall and server-side pricing | guest → 401; authenticated → a server-computed total; called twice → the same order |
| **9 · Payments core + Stripe** | Gateway port, registry, state machine, idempotency, payment service | a client claiming ₹1 against a ₹1,098 order is charged ₹1,098 and the lie is logged |
| **10 · Webhooks + settlement** | Raw-body signature verification, event dedupe, the one settlement transaction, the paywall | one webhook delivered twice → one settlement, one receipt |
| **11 · Razorpay, Cashfree, PayPal** | Three more adapters, no change to the payment or settlement services | contract tests parse all four payloads with the frontend's own schemas |
| **12 · Library, receipts, history** | Permanent ownership, receipt JSON and PDF, every payment attempt including the failures | the PDF's lines and total match the JSON exactly |
| **13 · Reconciliation + hardening** | The 15-minute sweep, circuit breakers, timeouts, scheduled pruning | a missed webhook costs latency, not correctness |

### The three tests worth knowing about

**The paywall sweep.** It walks the Express route table at runtime — not a
hand-written list — calls every registered endpoint as a buyer who owns a
prompt, and asserts no response contains a distinctive fragment from deep inside
that prompt's body. A route added in a later phase is covered the moment it is
registered.

We tried to break it, which is the only way to know a security test works.
Making `toListing` spread its database row failed the sweep on three endpoints
at once:

```
✗ GET /library     → 200
✗ GET /prompts     → 200
✗ GET /prompts/:id → 200
```

**And a finding.** The gate in BUILD_PROMPTS said "add `promptText` to
`LISTING_SELECT` and confirm the sweep fails". It does **not** fail — because
`toListing` builds its result field by field rather than spreading. That is
better than the gate assumed: two independent defences, not one. But the
documented gate would have passed while proving nothing, so it is corrected, and
a second suite now asserts the select half directly.

**The purchase, end to end.** One test walks a guest from an empty cart to an
owned prompt through the real application — real cart, real login wall, real
server pricing, real state machine, real settlement transaction, real webhook
route reading a real raw body. Only the Stripe SDK client is faked, and only at
the very edge, so the adapter itself is still under test.

### Six decisions that deviate from the documents

1. **Provider keys are required only for gateways you enable.** `.env` no longer
   demands twelve provider variables to boot. Naming a gateway in
   `ENABLED_GATEWAYS` is what makes its credentials mandatory; the process
   refuses to start and names the missing variable. This is the change that
   makes "add a key, restart, it works" literally true — and it removes the
   pressure to paste placeholder values, which are more dangerous than absent
   ones because they fail at the provider call instead of at boot.
2. **`COOKIE_DOMAIN` is now optional and unset by default.** Setting it to
   `localhost` broke the guest cart in testing: a client on `127.0.0.1` discards
   a cookie scoped to a host it is not on, and the session silently vanishes.
   Omitting the attribute scopes the cookie to the host that set it, which is
   both narrower and correct. Set it only for cross-subdomain deployments.
3. **`settlePayment` returns whether it settled.** It used to return nothing —
   and the webhook route then stamped `PROCESSED` over the `MISMATCHED` verdict
   settlement had just recorded, erasing the only signal that a provider
   disagreed with us about money. Caught by the integration suite.
4. **Postgres runs on host port 5433.** This machine has a native PostgreSQL on
   5432 that was silently winning the connection.
5. **Search is an expression index, not a stored generated column.** Prisma can
   neither represent a generated column nor ignore one. LLD.md is now corrected.
6. **`otp_challenges.phone` became `identifier`.** The same table backs phone
   verification and password reset, and a reset subject may be an email address.

---

## 2. How to access the items, data and platform

### Start everything

```bash
cd /d/claude/promptly-backend

docker compose -f docker/docker-compose.yml up -d   # postgres, redis, mailhog
npm run dev                                          # the API
```

The API listens on **http://localhost:8080**, base path **`/api/v1`**.

### Is my key working?

```bash
curl http://localhost:8080/api/v1/health/features
```

```json
{"gateways":["stripe"],"googleSignIn":true,"receiptArchive":false,"email":false,"sms":false}
```

That is the fastest way to tell whether something you put in `.env` took effect.
Booleans only — no secrets, no key prefixes.

### Endpoints live right now

**Public — no account needed**

| What | Try it |
|---|---|
| Liveness | `curl localhost:8080/api/v1/health` |
| Readiness | `curl localhost:8080/api/v1/health/ready` |
| Capabilities | `curl localhost:8080/api/v1/health/features` |
| Gallery | `curl "localhost:8080/api/v1/prompts?pageSize=5"` |
| Filter | `curl "localhost:8080/api/v1/prompts?category=Nature"` |
| Search | `curl "localhost:8080/api/v1/prompts?query=fog"` |
| Detail | `curl localhost:8080/api/v1/prompts/<id>` |
| Categories / creators | `curl localhost:8080/api/v1/categories` |

**Cart — works for guests, no account needed**

`GET /cart` · `POST /cart/items` · `DELETE /cart/items/:promptId` · `DELETE /cart`

**Account**

`POST /auth/signup` · `/auth/login` · `/auth/google` · `/auth/refresh` ·
`/auth/logout` · `GET /auth/session` · `/auth/otp/request` · `/auth/otp/verify` ·
`/auth/password/forgot` · `/auth/password/reset`

**Purchase — needs an account**

`POST /checkout/session` · `GET /orders` · `GET /orders/:id` ·
`GET /payments/history`

**Payments — needs an account and a provider key**

| Gateway | Endpoints |
|---|---|
| Stripe | `POST/GET /payments/stripe/intents[/:id]`, `POST …/:id/confirm` |
| Razorpay | `POST/GET /payments/razorpay/orders[/:id]`, `POST …/:id/verify` |
| PayPal | `POST/GET /payments/paypal/orders[/:id]`, `POST …/:id/capture` |
| Cashfree | `POST/GET /payments/cashfree/orders[/:id]`, `POST …/:id/verify` |
| Webhooks | `POST /webhooks/:gateway` — providers only, signature is the credential |

**Ownership — needs an account**

`GET /library` · `GET /prompts/:id/full` (the paywall) · `GET /receipts` ·
`GET /receipts/:number` · `GET /receipts/:number/pdf`

### Try the whole purchase yourself

```bash
# 1. Create an account (the cookie jar carries the session)
curl -c jar.txt -X POST localhost:8080/api/v1/auth/signup \
  -H 'Content-Type: application/json' \
  -d '{"name":"You","email":"you@example.com","password":"correct horse battery staple"}'
# → copy the accessToken out of the response

# 2. Add a prompt to the cart (take an id from GET /prompts)
curl -b jar.txt -X POST localhost:8080/api/v1/cart/items \
  -H 'Content-Type: application/json' -d '{"promptId":"<id>"}'

# 3. Get a server-priced order. Note: no body. That is the point.
curl -b jar.txt -X POST localhost:8080/api/v1/checkout/session \
  -H "Authorization: Bearer <accessToken>"
```

Step 4 is the payment, and that is where a Stripe key is needed.

### The cloud database (Neon)

The API now runs against **Neon**, not the local container: project
`promptly-backend` (`crimson-heart-94454857`), region `aws-us-east-2`,
database `neondb`, branch `br-damp-pine-ay8o9sr7`. All five migrations are
applied and the catalogue is seeded there — 20 free prompts, 10 categories,
5 creators, and the `prompts_access_price` CHECK live on the table.

`.env` holds two URLs and they are **not** the same host. `DATABASE_URL` is
Neon's *pooled* host (`…-pooler…`), which is what the application should use.
`DIRECT_URL` must be the *unpooled* host — the same name with `-pooler`
removed — because a migration takes an advisory lock that PgBouncer's
transaction pooling cannot hold across statements. Pointing both at the pooler
is the mistake that makes `prisma migrate deploy` hang or fail.

To point back at the local container instead, uncomment the two localhost lines
at the top of `.env`. The local Postgres is still there and still seeded; it is
now the second database, not the first.

### The data

| Thing | Where | Access |
|---|---|---|
| PostgreSQL 16 | `localhost:5433` (container `promptly-postgres`) | user / password / database all `promptly` |
| Test database | same instance, database `promptly_test` | recreated by the suite; safe to drop |
| Redis 7 | `localhost:6379` (container `promptly-redis`) | no auth locally |
| MailHog | **http://localhost:8025** | every outgoing email lands here |
| Browse the data | `npm run db:studio` → **http://localhost:5555** | Prisma Studio, all tables |
| SQL directly | `docker exec -it promptly-postgres psql -U promptly -d promptly` | |

Catalogue: **20 published prompts**, all `access = FREE` at price `0`, in 10
categories from 5 creators. Prices are paise when a prompt is sold
(`54900` = ₹549.00).

To see a paid prompt behave like one, mark a row and give it a price — the
CHECK constraint will reject either half on its own:

```sql
UPDATE prompts SET access = 'PAID', price_minor = 54900 WHERE slug = '<slug>';
```

The test database needs the same treatment as the dev one after a schema
change; it is a **separate database** on the same instance:

```bash
DATABASE_URL='postgresql://promptly:promptly@localhost:5433/promptly_test?schema=public' DIRECT_URL="$DATABASE_URL" npx prisma migrate deploy
DATABASE_URL='…promptly_test…' DIRECT_URL="$DATABASE_URL" npx tsx prisma/seed.ts
```

### Useful commands

```bash
npm run dev            # dev server, watch mode
npm test               # 49 tests: unit, contract, integration, security
npm run typecheck      # tsc --noEmit
npm run lint           # eslint, zero warnings tolerated
npm run build          # production build
npm run db:studio      # browse the database
npm run db:seed        # re-seed the catalogue
```

### The frontend

Still running against its MSW mocks. Connecting it is build phase 14 — the four
coordinated changes in [API.md §12](./API.md#12-coordinated-frontend-changes).
The backend was shaped to fit the frontend's existing adapters deliberately, so
those four changes are all that is needed.

---

## 3. What is needed from you (developer)

**Nothing is blocked today.** Every phase above runs on local Docker with no
external account. What the keys below unlock is *real money moving*, which is
the one thing that cannot be simulated.

### Needed to take a real payment

| # | What | Where to get it | Unlocks |
|---|---|---|---|
| 1 | **Stripe test secret key** (`sk_test_…`) | [Stripe Dashboard](https://dashboard.stripe.com/test/apikeys) → Developers → API keys | The whole purchase path against a real provider |
| 2 | **Stripe webhook signing secret** (`whsec_…`) | Install the Stripe CLI, run `stripe listen --forward-to localhost:8080/api/v1/webhooks/stripe` — it prints the secret | Real settlement, real entitlements, real receipts |

Paste both into `.env`, keep `ENABLED_GATEWAYS=stripe`, restart. That is the
entire integration. Stripe first is deliberate: it is the one gateway that
settles without a hosted window, so it exercises the whole path with no manual
browser step.

### Needed to widen payment options

| # | What | Where to get it | Note |
|---|---|---|---|
| 3 | **Razorpay test keys** — Key ID, Key Secret, webhook secret | [Razorpay Dashboard](https://dashboard.razorpay.com/app/keys) | Adds UPI, net banking and wallets — the methods most Indian buyers expect |
| 4 | **Cashfree sandbox** — App ID, Secret Key | [Cashfree Dashboard](https://merchant.cashfree.com/) | A second Indian route |
| 5 | **PayPal sandbox** — Client ID, Secret, Webhook ID | [PayPal Developer](https://developer.paypal.com/dashboard/applications/sandbox) | PayPal does not settle INR, so it stays invisible until the catalogue prices in another currency. Built and tested regardless |

For each: add the keys and add the id to `ENABLED_GATEWAYS`. The checkout picker
updates itself — `availableMethods` is computed from what each enabled gateway
can actually do in the order's currency.

### Needed for the account features

| # | What | Where to get it | Without it |
|---|---|---|---|
| 6 | **Google OAuth Client ID** — web type, `http://localhost:5173` and `http://localhost:8080` as authorised origins | [Google Cloud Console](https://console.cloud.google.com/apis/credentials) | `POST /auth/google` returns 503. Email/password signup is unaffected |
| 7 | **SMS provider API key** | Twilio, MSG91 or AWS SNS | OTP codes are logged instead of sent. **In India this also needs DLT registration for transactional SMS, which takes days — start that now even though nothing is waiting on it** |
| 8 | **Email provider API key** + verified sender | Resend, SendGrid or AWS SES | Receipt emails are logged instead of sent. The receipt is still in-app and still downloadable |

### Needed only for deployment

| # | What | Needed by |
|---|---|---|
| 9 | **AWS account** + an IAM role for GitHub Actions OIDC | Phase 15 |
| 10 | **Neon account** — a project with `main` and `staging` branches | Phase 15 |
| 11 | **Domain name** for the API, and an ACM certificate | Phase 15 |
| 12 | **S3 bucket** for receipt archiving | Optional even in production — receipts are rendered from the database on demand. The bucket buys seven-year retention, not correctness |
| 13 | **Live provider keys** | Only after the sandbox flow is proven end to end |

### How to hand them over

Put them in `.env`, which is git-ignored. **Do not paste secrets into chat.**

```bash
STRIPE_SECRET_KEY=sk_test_xxx
STRIPE_WEBHOOK_SECRET=whsec_xxx
ENABLED_GATEWAYS=stripe
```

`.env.example` documents every variable, what happens when it is absent, and
where to get it. `src/config/env.ts` validates all of them at boot and throws
with the exact field path if one is missing or malformed — so a bad key stops
the process at startup, never at checkout.

---

## 4. What is left

| Phase | What | Blocked on |
|---|---|---|
| **14** | Connect the frontend — the four changes in API.md §12 | Nothing |
| **15** | CI/CD, Terraform, AWS | AWS and Neon accounts |
| — | OpenTelemetry tracing, Sentry, i18n, saved payment methods | Not started, not scheduled |

---

## Change log

| Date | Phases | Summary |
|---|---|---|
| 2026-08-19 23:40 IST | 15 (partial) | **Ready to deploy on Render.** `render.yaml` describes the API image and a managed Redis, and deliberately does not describe the database — Postgres is Neon, outside Render. `ENABLED_GATEWAYS` may now be empty, which is what a free-only catalogue runs as: verified by booting the service with no gateway configured and watching the gallery serve normally while `/health/features` reported `"gateways":[]`. A placeholder Stripe key was rejected as the alternative, because `env.ts` checks key prefixes at boot and a value that parses only fails at the first real charge. DEVOPS.md §13 records the Render shape, the pooled/unpooled URL trap, why migrations run from a dev checkout rather than the runtime image, and what this deployment does not have (no CDN, no blue/green, no staging). Local dev server stopped; the local Postgres container remains as a second database. |
| 2026-08-19 23:05 IST | 15 (partial) | **The database moved to the cloud.** The Neon project was empty — no migrations, no rows. All five migrations were applied and the catalogue seeded there, verified by querying Neon directly rather than trusting the seeder: 20 prompts, all `FREE`, none priced, no preview equal to its prompt body, and `prompts_access_price` present on the table. `DIRECT_URL` was corrected to Neon's unpooled host, since a migration's advisory lock cannot survive PgBouncer. The API boots against it — `/health/ready` reports database and Redis ok, the gallery serves free prompts at price zero, an anonymous caller unlocks one under `private, no-store`, and the cart refuses it with `422 prompt_is_free`. Redis is still the local container. |
| 2026-08-19 22:10 IST | 13+ | **Free and paid prompts.** A new `access` column (`FREE`/`PAID`) with a biconditional CHECK constraint tying it to the price, a migration, and the whole launch catalogue seeded free. `releasePromptText` now decides on `access` before it ever selects `promptText`, so a free prompt releases to an anonymous caller while a paid one still answers 401 without a token and 403 without an entitlement. The cart refuses a free prompt (`422 prompt_is_free`) and checkout drops a line that turned free underneath a sitting cart (`now_free`, or `422 nothing_to_pay_for` when every line does). The frontend copies a free prompt straight to the clipboard from the gallery tile or the detail modal, sharing one query-cache entry so the grid never prefetches 20 prompt bodies. The purchase tests now seed their own paid prompts — borrowing the catalogue would have made every paywall assertion pass for the wrong reason. 49 backend tests and 40 frontend tests green; typecheck and lint clean on both. |
| 2026-08-17 23:55 IST | 5–13 | The complete purchase path: security sweep, identity with refresh-token reuse detection, guest cart with merge-on-login, the login wall and server-side pricing, the payment core and all four gateway adapters, webhooks and the one settlement transaction, the paywall, library, receipts with server-rendered PDFs, payment history, and reconciliation. Provider keys became conditional on `ENABLED_GATEWAYS`, so adding a key and restarting is the entire integration. Two real bugs found and fixed by the tests (a `MISMATCHED` verdict being overwritten, a cookie domain that discarded sessions). 41 tests; typecheck, lint and build clean. Three documents corrected where the code proved them wrong. |
| 2026-08-15 17:40 IST | 0–4 | Scaffold, schema with rule-carrying constraints, catalogue seeded from the frontend fixture, platform layer, public gallery with search and filters. |
| 2026-08-15 13:51 IST | — | Nine specification documents written and reviewed. |
