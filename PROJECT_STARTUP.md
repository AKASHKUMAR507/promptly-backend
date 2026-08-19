# Project Startup Guide

**System:** Promptly Backend
**Goal:** from an empty folder to a working API serving the AI PROMPTS catalogue, with a real payment settling end to end.
**Related documents:** [BRS](./BRS.md) · [SRS](./SRS.md) · [HLD](./HLD.md) · [LLD](./LLD.md) · [API](./API.md) · [DevOps](./DEVOPS.md) · [Project Guide](./PROJECT_GUIDE.md)

---

## 1. Prerequisites

| Tool | Version | Check |
|---|---|---|
| Node.js | 20 LTS | `node -v` |
| npm | 10+ | `npm -v` |
| Docker Desktop | latest | `docker --version` |
| Git | 2.40+ | `git --version` |
| psql (optional) | 16 | `psql --version` |

Accounts needed before you can go past §7:

- **Neon** — https://neon.tech (free tier is enough for development)
- **Google Cloud** — an OAuth 2.0 Client ID for sign-in
- **Stripe**, **Razorpay**, **PayPal**, **Cashfree** — sandbox/test credentials
- An email sender (Resend, SendGrid, SES) and an SMS sender for OTP

Everything through §9 works with local Docker Postgres and no external accounts
at all. Get that far first.

---

## 2. Scaffold

```bash
cd /d/claude/promptly-backend

npm init -y
git init

# runtime
npm i express cors helmet compression cookie-parser \
      @prisma/client zod jsonwebtoken argon2 \
      ioredis bullmq pino pino-http \
      google-auth-library stripe razorpay \
      @paypal/paypal-server-sdk \
      @aws-sdk/client-s3 @aws-sdk/s3-request-presigner \
      pdfkit nanoid date-fns

# development
npm i -D typescript tsx @types/node @types/express @types/cors \
        @types/compression @types/cookie-parser @types/jsonwebtoken \
        prisma vitest supertest @types/supertest \
        @testcontainers/postgresql nock \
        eslint @typescript-eslint/parser @typescript-eslint/eslint-plugin \
        eslint-plugin-import prettier
```

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "lib": ["ES2022"],
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "sourceMap": true,
    "baseUrl": "src",
    "paths": {
      "@/*": ["*"],
      "@config/*": ["config/*"],
      "@platform/*": ["platform/*"],
      "@modules/*": ["modules/*"],
      "@domain/*": ["domain/*"]
    }
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist", "tests"]
}
```

`package.json` scripts — copy from
[Project Guide §12](./PROJECT_GUIDE.md#12-commands).

Create the folder tree from [LLD §1](./LLD.md#1-repository-layout).

---

## 3. Environment file

```bash
cp .env.example .env
```

`.env.example` — commit this; never commit `.env`.

```bash
NODE_ENV=development
PORT=8080
API_BASE_PATH=/api/v1

# Local Docker Postgres: both point at the same instance.
# Deployed environments use Neon's POOLED host here and the DIRECT host below.
DATABASE_URL=postgresql://promptly:promptly@localhost:5432/promptly?schema=public
DIRECT_URL=postgresql://promptly:promptly@localhost:5432/promptly?schema=public

REDIS_URL=redis://localhost:6379

# Generate with the commands in §4.
JWT_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----"
JWT_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\n…\n-----END PUBLIC KEY-----"
JWT_ISSUER=promptly
JWT_AUDIENCE=promptly-web
ACCESS_TOKEN_TTL_SECONDS=900
REFRESH_TOKEN_TTL_DAYS=30

COOKIE_DOMAIN=localhost
CORS_ORIGINS=http://localhost:5173

GOOGLE_CLIENT_ID=xxxxxxxx.apps.googleusercontent.com

STRIPE_SECRET_KEY=sk_test_xxx
STRIPE_WEBHOOK_SECRET=whsec_xxx
RAZORPAY_KEY_ID=rzp_test_xxx
RAZORPAY_KEY_SECRET=xxx
RAZORPAY_WEBHOOK_SECRET=xxx
PAYPAL_CLIENT_ID=xxx
PAYPAL_CLIENT_SECRET=xxx
PAYPAL_WEBHOOK_ID=xxx
PAYPAL_MODE=sandbox
CASHFREE_APP_ID=xxx
CASHFREE_SECRET_KEY=xxx
CASHFREE_MODE=sandbox

# Start with one gateway. Add the others as you wire them up.
ENABLED_GATEWAYS=stripe,razorpay,cashfree

S3_BUCKET_RECEIPTS=promptly-receipts-dev
AWS_REGION=ap-south-1

EMAIL_API_KEY=dev
EMAIL_FROM=receipts@promptly.local
SMS_API_KEY=dev
```

`config/env.ts` ([LLD §2](./LLD.md#2-configuration)) validates all of this at
import. **A missing or malformed value stops the process at boot** — which is the
point. You will never discover a bad key at checkout time.

---

## 4. Generate the JWT keypair

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out jwt-private.pem
openssl rsa -pubout -in jwt-private.pem -out jwt-public.pem

# Fold into single-line \n form for .env
awk 'BEGIN{ORS="\\n"} {print}' jwt-private.pem
awk 'BEGIN{ORS="\\n"} {print}' jwt-public.pem
```

Paste each into `.env` between double quotes. Then:

```bash
rm jwt-private.pem jwt-public.pem
echo "*.pem" >> .gitignore
```

In deployed environments these live in Secrets Manager and never touch a file
([DevOps §10](./DEVOPS.md#10-security-operations)).

---

## 5. Start the infrastructure

Create `docker/docker-compose.yml` from
[DevOps §3.1](./DEVOPS.md#31-docker-composeyml), then:

```bash
docker compose -f docker/docker-compose.yml up -d postgres redis mailhog
docker compose -f docker/docker-compose.yml ps
```

Verify:

```bash
docker exec -it $(docker ps -qf name=postgres) psql -U promptly -d promptly -c '\l'
docker exec -it $(docker ps -qf name=redis) redis-cli ping     # → PONG
```

MailHog's web UI is at http://localhost:8025 — every outgoing email in
development lands there instead of a real inbox.

---

## 6. Database schema

```bash
npx prisma init --datasource-provider postgresql
```

Replace `prisma/schema.prisma` with the schema in
[LLD §3.1](./LLD.md#31-prisma-schema), then:

```bash
npm run db:migrate -- --name init
```

Now add the raw SQL from [LLD §3.2](./LLD.md#32-raw-sql-added-by-migration) —
the search vector, the check constraints, the partial unique index, the receipt
sequence and the append-only rules:

```bash
npx prisma migrate dev --create-only --name constraints_and_search
# paste the SQL into the generated migration.sql, then
npx prisma migrate dev
```

Confirm the constraints exist. **They carry business rules; a missing one is a
silent hole, not a cosmetic gap:**

```bash
docker exec -it $(docker ps -qf name=postgres) psql -U promptly -d promptly -c "\d prompts"
docker exec -it $(docker ps -qf name=postgres) psql -U promptly -d promptly \
  -c "SELECT indexname FROM pg_indexes WHERE tablename IN ('prompts','payments','entitlements','receipts');"
```

You should see `prompts_search_idx`, `payments_one_live_per_order`, and the
unique indexes on `entitlements (user_id, prompt_id)` and `receipts (payment_id)`.

---

## 7. Seed the catalogue

The seed comes from the frontend's own fixture table,
`payments-web/src/test/msw/prompt-catalogue.ts` — 20 rows, ten categories, five
creators, priced in paise. Using it means the gallery looks identical the moment
you switch MSW off.

```ts
// prisma/seed.ts
import { PrismaClient } from '@prisma/client';
import { toPreviewText } from '../src/modules/catalogue/preview';
import { PROMPT_CATALOGUE } from './catalogue-fixture';   // copied from the frontend

const prisma = new PrismaClient();

async function main() {
  for (const name of ['Nature','Professional','House','Person','Animal',
                      'Abstract','Food','Architecture','Product','Fantasy']) {
    await prisma.category.upsert({
      where: { name },
      create: { name, slug: name.toLowerCase() },
      update: {},
    });
  }

  for (const row of PROMPT_CATALOGUE) {
    const category = await prisma.category.findUniqueOrThrow({ where: { name: row.category } });
    const creator  = await prisma.creator.upsert({
      where: { name: row.creator },
      create: { name: row.creator, slug: slugify(row.creator) },
      update: {},
    });

    await prisma.prompt.upsert({
      where: { slug: slugify(row.title) },
      create: {
        slug: slugify(row.title),
        title: row.title,
        categoryId: category.id,
        creatorId: creator.id,
        priceMinor: row.priceMinor,          // already paise — no conversion
        currency: 'INR',
        outputType: row.outputType.toUpperCase() as never,
        aspect: toAspectEnum(row.aspect),    // "16/9" → R16_9
        model: row.model,
        tokens: row.tokens,
        promptText: row.promptText,
        previewText: toPreviewText(row.promptText),
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
      update: {},
    });
  }
}

main().finally(() => prisma.$disconnect());
```

```bash
npm run db:seed
npm run db:studio     # http://localhost:5555 — confirm 20 prompts, 10 categories
```

**Check one thing in Studio before moving on:** `previewText` must be a truncated
version of `promptText` ending in `…`, and the two must be different. If they are
identical, the truncation is not running and the paywall's shop window is showing
the whole product.

---

## 8. Minimal server

Build in this order. Each step is verifiable on its own.

**8.1** `src/config/env.ts` — from [LLD §2](./LLD.md#2-configuration).
**8.2** `src/platform/errors/app-error.ts` and `error-handler.ts` — from [LLD §5.1](./LLD.md#51-error-handler--the-only-place-an-error-becomes-a-response).
**8.3** `src/platform/logging/logger.ts` with the redaction list from [LLD §5.2](./LLD.md#52-log-redaction).
**8.4** `src/platform/db/prisma.ts` and `transaction.ts`.
**8.5** `src/app.ts`:

```ts
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { env } from '@config/env';
import { requestId } from '@platform/middleware/request-id';
import { errorHandler } from '@platform/errors/error-handler';
import { webhookRouter } from '@modules/payments/webhook.routes';
import { apiRouter } from './routes';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);           // behind the ALB
  app.use(helmet());
  app.use(cors({
    origin: env.CORS_ORIGINS,
    credentials: true,                 // the frontend sends withCredentials
    exposedHeaders: ['X-Request-Id'],
  }));
  app.use(compression());
  app.use(cookieParser());
  app.use(requestId);

  // BEFORE the JSON parser: webhook signatures are computed over the raw body,
  // and a parsed-then-restringified body will not match (SRS FR-5.32).
  app.use(`${env.API_BASE_PATH}/webhooks`, webhookRouter);

  app.use(express.json({ limit: '100kb' }));
  app.use(env.API_BASE_PATH, apiRouter);
  app.use(errorHandler);               // last, always

  return app;
}
```

**8.6** `src/server.ts` — listen plus the graceful shutdown from
[DevOps §2.3](./DEVOPS.md#23-graceful-shutdown).

```bash
npm run dev
curl http://localhost:8080/api/v1/health
# {"status":"ok","version":"0.1.0","uptime":3}
```

---

## 9. Build order

Follow the phases from [BRS §9](./BRS.md#9-delivery-phases). Each has a check you
can run before moving on.

### P1 — Catalogue

Build `modules/catalogue/` in the order: schemas → repository → service →
controller → routes.

```bash
curl "http://localhost:8080/api/v1/prompts?pageSize=2" | jq
curl "http://localhost:8080/api/v1/prompts?category=Nature&query=fog" | jq
curl "http://localhost:8080/api/v1/categories" | jq
```

✅ **Gate:** the response is a `{ items, page }` envelope and
`jq '.items[] | has("promptText")'` prints `false` for every row.

### P2 — Identity

`modules/identity/`. Password first, Google second — Google needs a real client id
and password auth does not.

```bash
curl -X POST http://localhost:8080/api/v1/auth/signup \
  -H 'Content-Type: application/json' \
  -d '{"name":"Test Buyer","email":"buyer@example.com","password":"correct horse battery staple"}' \
  -c cookies.txt | jq

curl -X POST http://localhost:8080/api/v1/auth/refresh -b cookies.txt -c cookies.txt | jq
```

✅ **Gate:** refresh returns a new access token, and replaying the *old* cookie
returns `401` — reuse detection is working.

### P3 — Cart and checkout

```bash
# guest cart
curl -X POST http://localhost:8080/api/v1/cart/items \
  -H 'Content-Type: application/json' -d '{"promptId":"<id>"}' \
  -c guest.txt | jq

# the wall
curl -X POST http://localhost:8080/api/v1/checkout/session -b guest.txt -i | head -1
# HTTP/1.1 401 Unauthorized     ← correct

# log in carrying the guest cookie, then retry
```

✅ **Gate:** after login the cart still holds the guest's lines, and
`/checkout/session` returns a `total` the server computed — not one you sent.

### P4 — Payments

Start with **Stripe only** (`ENABLED_GATEWAYS=stripe`). It is the one gateway that
settles without a hosted window, so it exercises the whole path with no manual
browser step.

Forward webhooks locally with the Stripe CLI:

```bash
stripe listen --forward-to localhost:8080/api/v1/webhooks/stripe
# copy the printed whsec_… into STRIPE_WEBHOOK_SECRET and restart
stripe trigger payment_intent.succeeded
```

✅ **Gate:** the webhook is signature-verified, `payments.status` becomes
`SUCCEEDED`, and a `payment_events` row records the transition.

For Razorpay and Cashfree, expose your local server so their sandboxes can reach
it:

```bash
ngrok http 8080
# register https://<id>.ngrok.io/api/v1/webhooks/razorpay in the dashboard
```

### P5 — Ownership

```bash
# owned
curl -H "Authorization: Bearer $TOKEN" \
  http://localhost:8080/api/v1/prompts/<owned-id>/full | jq

# not owned
curl -H "Authorization: Bearer $TOKEN" \
  http://localhost:8080/api/v1/prompts/<other-id>/full -i | head -1
# HTTP/1.1 403 Forbidden
```

✅ **Gate:** `403` for a non-owner, and the 403 body contains no fragment of the
prompt. Then grep the server logs for a distinctive phrase from the released
prompt — it must not appear.

### P6 — Receipts

✅ **Gate:** buy four prompts in one payment. There must be **four** entitlements
and **exactly one** receipt, numbered `AIP-2026-0001`. Buy again: `AIP-2026-0002`.

### P7 — Hardening

Rate limits, reconciliation job, alerts, load test.

---

## 10. Connect the frontend

```bash
# payments-web/.env
VITE_API_BASE_URL=http://localhost:8080/api/v1
VITE_APP_ENV=development
VITE_MERCHANT_NAME=AI PROMPTS
VITE_STRIPE_PUBLISHABLE_KEY=pk_test_xxx
VITE_RAZORPAY_KEY_ID=rzp_test_xxx
VITE_PAYPAL_CLIENT_ID=xxx
VITE_CASHFREE_MODE=sandbox
VITE_ENABLED_GATEWAYS=stripe,razorpay,cashfree
```

Then disable MSW so the app talks to the real API. Find where the worker starts
(`src/app/` or `src/main.tsx`) and gate it behind a flag rather than deleting it —
MSW is still what the frontend's own test suite runs against.

Apply the four coordinated changes from
[API §12](./API.md#12-coordinated-frontend-changes) in this order:

1. **CC-1** — `fetchPrompts` parses `{ items, page }`. Without this the gallery is blank.
2. **CC-2** — checkout calls `POST /checkout/session` for a server order id. Without this every payment attempt is a `404 order_not_found`.
3. **CC-3** — library, orders and receipts read from the API.
4. **CC-4** — receipt number and PDF come from the server.

✅ **Gate:** open http://localhost:5173. The gallery renders 20 prompts from
Postgres, a prompt detail shows only the preview, checkout demands a login, and a
completed sandbox payment puts the prompt in a library that survives a hard
refresh.

---

## 11. Verify the whole thing

```bash
npm run typecheck && npm run lint && npm test
```

Then walk the flow by hand, once, in a browser:

| Step | Expect |
|---|---|
| Browse the gallery as a guest | 20 prompts, no account required |
| Search a word that appears only deep in a prompt body | The listing is found; the preview still shows only the teaser |
| Add two prompts to the cart as a guest | Cart badge shows 2 |
| Click checkout | The login wall |
| Sign up with Google | Both cart lines still there |
| Pay in a sandbox | Success screen, receipt `AIP-2026-0001` |
| Open the library | Both prompts, full text visible |
| Hard-refresh and log out and back in | Library still there — this is the thing the old store could not do |
| Open a prompt you did not buy | Preview only; the network tab shows a `403` on `/full` |
| Download the receipt | One PDF, both lines, one total |

---

## 12. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Invalid environment configuration` at boot | A required variable is missing or malformed | Read the listed paths; this is `config/env.ts` doing its job |
| `Can't reach database server` | Postgres container not up | `docker compose up -d postgres` |
| `prisma migrate` hangs or errors on a pooled URL | Migrations need a session connection | Point `DIRECT_URL` at Neon's **direct** host, not `-pooler` |
| `too many connections` | `connection_limit` × task count exceeds the ceiling | Lower `connection_limit`; see [DevOps §6.2](./DEVOPS.md#62-database-connections) |
| CORS error in the browser | Origin missing, or `credentials` not enabled | Add the origin to `CORS_ORIGINS`; confirm `credentials: true` on both sides |
| Refresh cookie never sent | Cookie `path`/`domain` mismatch | `COOKIE_DOMAIN=localhost`, path `/api/v1/auth`, and the frontend must send `withCredentials` |
| Webhook signature always fails | JSON parser ran before the webhook route | Mount `webhookRouter` **before** `express.json()` — see §8.5 |
| Webhook signature fails on Cashfree only | Timestamp skew | Sync the clock; reject skew > 5 minutes |
| Frontend gallery is blank, no error | Response is an envelope, client expects an array | Apply CC-1 |
| Every payment returns `404 order_not_found` | Client is still minting `crypto.randomUUID()` as `orderId` | Apply CC-2 |
| Charged amount ≠ cart total | Working as designed — the server charges the order | Check the warning log; the client's amount is advisory |
| `403 not_entitled` after a successful payment | Settlement never ran — the webhook did not arrive | Check `webhook_events`; run the reconciliation job |
| Two receipts for one payment | Should be impossible — `@unique` on `paymentId` | The settlement transaction has been split; revert that |
| `promptText` visible in a listing | `LISTING_SELECT` was widened, or an `include` replaced a `select` | Revert; the security sweep test should have caught it |

---

## 13. First-week checklist

- [ ] Repository scaffolded, `tsconfig` strict, ESLint layer rules in place
- [ ] Docker Compose up; Postgres and Redis healthy
- [ ] Prisma schema migrated, including the raw SQL constraints
- [ ] Catalogue seeded from the frontend fixture; previews truncated
- [ ] `/health` and `/health/ready` green
- [ ] `GET /prompts` paginating, filtering and searching
- [ ] Security sweep test written and passing **before** the first payment endpoint exists
- [ ] Signup, login, refresh with rotation and reuse detection
- [ ] Guest cart, merge-on-login
- [ ] `POST /checkout/session` pricing from the server's own cart
- [ ] One gateway settling end to end via a verified webhook
- [ ] Entitlement granted inside the settlement transaction
- [ ] `GET /prompts/:id/full` returning `403` for a non-owner
- [ ] One receipt per payment, sequentially numbered
- [ ] Frontend connected with MSW off and the four coordinated changes applied
- [ ] CI running lint, typecheck, unit, integration and contract suites
