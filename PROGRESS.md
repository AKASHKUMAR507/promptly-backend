# Progress

**Project:** Promptly Backend — API for the AI PROMPTS marketplace
**Last updated:** 2026-08-15 17:40 IST
**Build order:** [BUILD_PROMPTS.md](./BUILD_PROMPTS.md) · **Phase 4 of 16 complete**

---

## 1. What has been done

### Documentation — complete

Nine documents at the top level of this folder. They are the specification the
code is being built against, not notes written afterwards.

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

### Code — phases 0 to 4 of 16

Three commits. `npm run typecheck` and `npm run lint` are both clean.

| Phase | What was built | Verified by |
|---|---|---|
| **0 · Scaffold** | TypeScript strict, ESLint enforcing the layer rules as real build failures, Docker Compose, multi-stage Dockerfile with `tini` so `SIGTERM` reaches Node | typecheck + lint clean; containers healthy |
| **1 · Schema** | 17 models, plus a hand-written migration carrying the constraints that enforce business rules **in the database** | a negative price is rejected by Postgres; `payments_one_live_per_order`, unique `(userId, promptId)` and unique `paymentId` all present; `next_receipt_number()` returns `AIP-2026-0001` |
| **2 · Seed** | The frontend's own 20-row catalogue, 10 categories, 5 creators, prices in paise | no seeded preview equals its prompt; every preview truncated at a word boundary |
| **3 · Platform** | Error taxonomy aligned to the frontend's `ErrorKind`, log redaction with `promptText` first on the list, request context, Prisma + Redis lifecycles, health and readiness | `/health` stays 200 while `/health/ready` returns 503 with Redis stopped |
| **4 · Catalogue** | Public gallery, detail, full-text search, filters, pagination, ETag | see below |

**The gate that matters most**, run against the live API:

```
items returned       : 20
any item promptText  : false
body has prompt_text : false

search "reflecting" →  Glass pavilion reflecting a quiet lake  | preview has it? false
                       Moss-covered forest ravine at dawn      | preview has it? false
```

Both prompts matched on a word that appears **only deep inside the prompt body**,
and both responses carried only the truncated preview. Search sees everything;
the wire carries the shop window. That is the product's entire premise working.

### Three decisions that deviate from the documents

1. **Postgres runs on host port 5433, not 5432.** This machine already has a
   native PostgreSQL on 5432 which was silently winning the connection and
   failing authentication. The container was moved rather than touching the
   existing install.
2. **Search is an expression index, not a stored generated column.** The
   generated column the LLD specified is one Prisma can neither represent nor
   ignore, so every `prisma migrate dev` offered to drop the generation
   expression. The expression index gives the same query plan and leaves the
   table shape untouched — `migrate dev` now reports "Already in sync".
3. **Columns carry `@map` to snake_case.** PROJECT_GUIDE §7.2 specifies
   snake_case and the migration SQL assumed it, but Prisma defaults to camelCase
   columns.

> LLD.md still describes the generated column and does not mention the port.
> Both need correcting — a stale document is a bug by this project's own rule.

---

## 2. How to access the items, data and platform

### Start everything

```bash
cd /d/claude/promptly-backend

# infrastructure
docker compose -f docker/docker-compose.yml up -d

# the API
npm run dev
```

The API listens on **http://localhost:8080**, base path **`/api/v1`**.

### Endpoints live right now

| What | Try it |
|---|---|
| Liveness | `curl http://localhost:8080/api/v1/health` |
| Readiness | `curl http://localhost:8080/api/v1/health/ready` |
| Gallery | `curl "http://localhost:8080/api/v1/prompts?pageSize=5"` |
| Filter | `curl "http://localhost:8080/api/v1/prompts?category=Nature"` |
| Search | `curl "http://localhost:8080/api/v1/prompts?query=fog"` |
| Sort | `curl "http://localhost:8080/api/v1/prompts?sort=price_asc"` |
| Detail | `curl http://localhost:8080/api/v1/prompts/<id>` |
| Categories | `curl http://localhost:8080/api/v1/categories` |
| Creators | `curl http://localhost:8080/api/v1/creators` |

Not built yet: cart, auth, checkout, payments, library, receipts.

### The data

| Thing | Where | Access |
|---|---|---|
| PostgreSQL 16 | `localhost:5433` (Docker container `promptly-postgres`) | user `promptly`, password `promptly`, database `promptly` |
| Redis 7 | `localhost:6379` (container `promptly-redis`) | no auth locally |
| MailHog | web UI at **http://localhost:8025** | every outgoing email lands here instead of a real inbox |
| Browse the data | `npm run db:studio` → **http://localhost:5555** | Prisma Studio, all tables |
| SQL directly | `docker exec -it promptly-postgres psql -U promptly -d promptly` | |

Catalogue contents: **20 published prompts**, 10 categories, 5 creators, priced
in paise (`54900` = ₹549.00).

### Useful commands

```bash
npm run dev            # dev server, watch mode
npm run typecheck      # tsc --noEmit
npm run lint           # eslint, zero warnings tolerated
npm test               # vitest (suites arrive in phase 5)
npm run db:studio      # browse the database
npm run db:seed        # re-seed the catalogue
npm run db:migrate     # apply a new migration
```

### The frontend

Not yet connected. It still runs against its MSW mocks. Connecting it needs the
four coordinated changes in [API.md §12](./API.md#12-coordinated-frontend-changes),
which land in build phase 14.

---

## 3. What is needed from you (developer)

**Nothing is blocked today.** Phases 0–4 run entirely on local Docker with no
external account. The items below are needed before the phase in the right-hand
column can be completed.

### Needed soon

| # | What | Where to get it | Needed by |
|---|---|---|---|
| 1 | **Google OAuth Client ID** — web application type, with `http://localhost:5173` and `http://localhost:8080` as authorised origins | [Google Cloud Console](https://console.cloud.google.com/apis/credentials) → Credentials → Create OAuth client ID | **Phase 6** (identity) |
| 2 | **Stripe test keys** — secret key (`sk_test_…`) and publishable key (`pk_test_…`) | [Stripe Dashboard](https://dashboard.stripe.com/test/apikeys) → Developers → API keys | **Phase 9** (first payment) |
| 3 | **Stripe webhook signing secret** (`whsec_…`) | Install the Stripe CLI, run `stripe listen --forward-to localhost:8080/api/v1/webhooks/stripe` — it prints the secret | **Phase 10** (settlement) |

Stripe first, deliberately: it is the one gateway that settles without a hosted
window, so it exercises the entire payment path with no manual browser step.

### Needed later

| # | What | Where to get it | Needed by |
|---|---|---|---|
| 4 | **Razorpay test keys** — Key ID (`rzp_test_…`), Key Secret, webhook secret | [Razorpay Dashboard](https://dashboard.razorpay.com/app/keys) → Settings → API Keys | **Phase 11** |
| 5 | **Cashfree sandbox** — App ID, Secret Key | [Cashfree Merchant Dashboard](https://merchant.cashfree.com/) → Developers → API Keys | **Phase 11** |
| 6 | **PayPal sandbox** — Client ID, Secret, Webhook ID | [PayPal Developer](https://developer.paypal.com/dashboard/applications/sandbox) | **Phase 11** |
| 7 | **Transactional email provider** — API key and a verified sender address | Resend, SendGrid or AWS SES | **Phase 12** (receipt emails) |
| 8 | **SMS provider for OTP** — API key. In India this also needs **DLT registration** for transactional SMS, which takes days, so start it early | Twilio, MSG91 or AWS SNS | **Phase 6** (phone signup) |

### Needed only for deployment

| # | What | Needed by |
|---|---|---|
| 9 | **AWS account** + an IAM role for GitHub Actions OIDC | **Phase 15** |
| 10 | **Neon account** — a project with `main` and `staging` branches | **Phase 15** |
| 11 | **Domain name** for the API, and an ACM certificate | **Phase 15** |
| 12 | **Live provider keys** — only after the sandbox flow is proven end to end | production launch |

### How to hand them over

Put them in `.env` (already git-ignored) — do not paste secrets into chat:

```bash
GOOGLE_CLIENT_ID=xxxxxxxx.apps.googleusercontent.com
STRIPE_SECRET_KEY=sk_test_xxx
STRIPE_WEBHOOK_SECRET=whsec_xxx
```

`.env.example` lists every variable. `src/config/env.ts` validates all of them
at boot and throws with the exact field path if one is missing or malformed — so
a bad key stops the process at startup, never at checkout.

---

## Change log

| Date | Phases | Summary |
|---|---|---|
| 2026-08-15 17:40 IST | 0–4 | Scaffold, schema with rule-carrying constraints, catalogue seeded from the frontend fixture, platform layer, public gallery with search and filters. All gates passed; 3 commits; typecheck and lint clean. |
| 2026-08-15 13:51 IST | — | Nine specification documents written and reviewed. |
