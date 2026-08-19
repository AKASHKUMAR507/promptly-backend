# Low-Level Design (LLD)

**System:** Promptly Backend
**Document version:** 1.0
**Related documents:** [BRS](./BRS.md) · [SRS](./SRS.md) · [HLD](./HLD.md) · [API](./API.md) · [DevOps](./DEVOPS.md) · [Project Guide](./PROJECT_GUIDE.md) · [Project Startup](./PROJECT_STARTUP.md)

This document is the implementation blueprint: file layout, schema, algorithms
and the exact rules each module enforces. Where it shows code, the code is
normative — that is the shape to build.

---

## 1. Repository layout

```
promptly-backend/
├── BRS.md  SRS.md  HLD.md  LLD.md  API.md  DEVOPS.md
├── PROJECT_GUIDE.md  PROJECT_STARTUP.md  README.md
├── prisma/
│   ├── schema.prisma
│   ├── migrations/
│   └── seed.ts                     # seeds the 20 catalogue rows + categories
├── src/
│   ├── server.ts                   # process entry: listen, signals, shutdown
│   ├── app.ts                      # express app assembly (no listen — testable)
│   │
│   ├── config/
│   │   ├── env.ts                  # Zod-validated environment, throws at boot
│   │   └── constants.ts
│   │
│   ├── platform/                   # cross-cutting, no business rules
│   │   ├── http/
│   │   │   ├── async-handler.ts
│   │   │   ├── respond.ts
│   │   │   └── request-context.ts  # AsyncLocalStorage: requestId, userId
│   │   ├── errors/
│   │   │   ├── app-error.ts        # taxonomy mirroring the frontend
│   │   │   └── error-handler.ts    # the only place an error becomes a response
│   │   ├── logging/
│   │   │   ├── logger.ts           # pino
│   │   │   └── redact.ts           # promptText, password, token, secret
│   │   ├── db/
│   │   │   ├── prisma.ts           # singleton client
│   │   │   └── transaction.ts      # withTransaction helper
│   │   ├── cache/redis.ts
│   │   ├── queue/queue.ts          # BullMQ: pdf, email
│   │   ├── storage/s3.ts
│   │   └── middleware/
│   │       ├── request-id.ts
│   │       ├── authenticate.ts     # required
│   │       ├── optional-auth.ts    # populates user if a token is present
│   │       ├── require-role.ts
│   │       ├── validate.ts         # Zod: body / query / params
│   │       ├── rate-limit.ts
│   │       ├── idempotency.ts
│   │       └── raw-body.ts         # webhooks only
│   │
│   ├── modules/
│   │   ├── catalogue/
│   │   │   ├── catalogue.routes.ts
│   │   │   ├── catalogue.controller.ts
│   │   │   ├── catalogue.service.ts
│   │   │   ├── prompt.repository.ts
│   │   │   ├── catalogue.schemas.ts
│   │   │   ├── listing.mapper.ts       # the projection boundary
│   │   │   └── preview.ts              # previewText derivation
│   │   ├── identity/
│   │   │   ├── auth.routes.ts  auth.controller.ts
│   │   │   ├── auth.service.ts         # signup, login, google
│   │   │   ├── token.service.ts        # issue, rotate, revoke
│   │   │   ├── password.service.ts     # argon2id, breach check
│   │   │   ├── google.client.ts        # JWKS verification
│   │   │   ├── otp.service.ts
│   │   │   ├── user.repository.ts  session.repository.ts
│   │   │   └── auth.schemas.ts
│   │   ├── cart/
│   │   │   ├── cart.routes.ts  cart.controller.ts  cart.service.ts
│   │   │   ├── cart.repository.ts
│   │   │   ├── cart-resolver.ts        # user cart vs guest cookie cart
│   │   │   └── cart-merge.ts           # on login/signup
│   │   ├── checkout/
│   │   │   ├── checkout.routes.ts  checkout.controller.ts
│   │   │   ├── checkout.service.ts     # re-price, build order
│   │   │   ├── order.repository.ts
│   │   │   └── order.routes.ts         # history
│   │   ├── payments/
│   │   │   ├── payment.routes.ts       # 4 gateway groups
│   │   │   ├── webhook.routes.ts
│   │   │   ├── controllers/{stripe,razorpay,paypal,cashfree}.controller.ts
│   │   │   ├── payment.service.ts      # provider-agnostic core
│   │   │   ├── settlement.service.ts   # THE transaction
│   │   │   ├── payment-machine.ts      # legal transitions
│   │   │   ├── payment.repository.ts  payment-event.repository.ts
│   │   │   ├── idempotency.repository.ts
│   │   │   ├── gateways/
│   │   │   │   ├── gateway.port.ts     # the interface
│   │   │   │   ├── gateway.registry.ts
│   │   │   │   ├── stripe/{adapter.ts,schemas.ts,webhook.ts,client.ts}
│   │   │   │   ├── razorpay/…  paypal/…  cashfree/…
│   │   │   └── reconciliation.job.ts
│   │   ├── entitlements/
│   │   │   ├── entitlement.service.ts  # grant() — internal only
│   │   │   ├── entitlement.repository.ts
│   │   │   ├── library.routes.ts  library.controller.ts  library.service.ts
│   │   ├── receipts/
│   │   │   ├── receipt.routes.ts  receipt.controller.ts  receipt.service.ts
│   │   │   ├── receipt.repository.ts
│   │   │   ├── receipt-number.ts       # sequence allocation
│   │   │   └── receipt-pdf.ts          # server-side typesetting
│   │   ├── notifications/
│   │   │   ├── email.service.ts  sms.service.ts  templates/
│   │   └── admin/
│   │       ├── admin.routes.ts  admin.controller.ts  refund.service.ts
│   │
│   ├── domain/                      # pure: no express, no prisma
│   │   ├── money.ts                 # mirrors the frontend byte for byte
│   │   ├── payment-status.ts
│   │   ├── gateway-id.ts
│   │   ├── payment-method.ts
│   │   └── order-status.ts
│   │
│   └── jobs/
│       ├── scheduler.ts
│       ├── expire-carts.job.ts
│       └── expire-payments.job.ts
│
├── tests/
│   ├── integration/                 # Supertest + Testcontainers Postgres
│   ├── contract/                    # against the frontend's Zod schemas
│   ├── unit/
│   └── fixtures/
├── docker/  Dockerfile  docker-compose.yml
├── .github/workflows/
└── openapi/openapi.json             # generated from Zod
```

### 1.1 Layer rules (lint-enforced)

| Layer | May import | Must not import |
|---|---|---|
| `domain/` | zod | everything else |
| `platform/` | domain, node, libs | `modules/` |
| `modules/*/repository` | prisma, domain | express, other modules |
| `modules/*/service` | own repository, domain, platform | express, `req`/`res`, other modules' repositories |
| `modules/*/controller` | own service, express | prisma |
| `modules/payments/gateways/*` | platform, domain | other gateways, other modules |

A service that imports `express` is a lint error. A controller that imports
`prisma` is a lint error. This is the same discipline the frontend applies with
its `@payments` / `@features` boundaries, for the same reason: the rule survives
only if a machine checks it.

---

## 2. Configuration

**Optional by default, mandatory by consequence.** Provider credentials, the
Google client id, the S3 bucket and the notification keys are all optional in
the schema. What makes a provider's keys mandatory is naming that provider in
`ENABLED_GATEWAYS`: a `superRefine` then requires each of its variables and
names the missing one in the boot error.

The reason is that requiring all twelve provider variables unconditionally means
a developer holding only Stripe credentials cannot boot the service at all,
which pushes everyone towards pasting placeholder values — and **a placeholder
that parses is more dangerous than a variable that is absent**, because it fails
at the provider call rather than at boot. The rule this encodes: a gateway you
have enabled must be fully configured; a gateway you have not enabled needs
nothing. Adopting a new provider is its keys in `.env`, its id in
`ENABLED_GATEWAYS`, and a restart.

The optional capabilities are surfaced as booleans by `GET /health/features`, so
"did the key I just added take effect" has an answer that is not "attempt a
payment".

`COOKIE_DOMAIN` is optional for a different reason: a cookie with no `Domain`
attribute is scoped to the exact host that set it, which is both the narrower
and the correct default. Set it only when the API and the app are on different
subdomains of one registrable domain.

```ts
// src/config/env.ts — parsed once at import; a bad value stops the process at boot,
// never at checkout. Mirrors the frontend's env.ts intent exactly.
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']),
  PORT: z.coerce.number().int().positive().default(8080),
  API_BASE_PATH: z.string().default('/api/v1'),

  DATABASE_URL: z.string().url(),        // Neon POOLED endpoint (-pooler host)
  DIRECT_URL: z.string().url(),          // Neon direct endpoint — migrations only
  REDIS_URL: z.string().url(),

  JWT_PRIVATE_KEY: z.string().min(1),    // RS256 PEM
  JWT_PUBLIC_KEY: z.string().min(1),
  JWT_ISSUER: z.string().default('promptly'),
  JWT_AUDIENCE: z.string().default('promptly-web'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().default(30),

  COOKIE_DOMAIN: z.string(),
  CORS_ORIGINS: z.string().transform((v) => v.split(',').map((s) => s.trim())),

  GOOGLE_CLIENT_ID: z.string().min(1),

  STRIPE_SECRET_KEY: z.string().startsWith('sk_'),
  STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_'),
  RAZORPAY_KEY_ID: z.string().min(1),
  RAZORPAY_KEY_SECRET: z.string().min(1),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1),
  PAYPAL_CLIENT_ID: z.string().min(1),
  PAYPAL_CLIENT_SECRET: z.string().min(1),
  PAYPAL_WEBHOOK_ID: z.string().min(1),
  PAYPAL_MODE: z.enum(['sandbox', 'live']),
  CASHFREE_APP_ID: z.string().min(1),
  CASHFREE_SECRET_KEY: z.string().min(1),
  CASHFREE_MODE: z.enum(['sandbox', 'production']),

  ENABLED_GATEWAYS: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()))
    .pipe(z.array(z.enum(['stripe', 'razorpay', 'paypal', 'cashfree'])).nonempty()),

  S3_BUCKET_RECEIPTS: z.string().min(1),
  AWS_REGION: z.string().default('ap-south-1'),

  EMAIL_API_KEY: z.string().min(1),
  EMAIL_FROM: z.string().email(),
  SMS_API_KEY: z.string().min(1),
});

function parseEnv() {
  const result = EnvSchema.safeParse(process.env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

export const env = parseEnv();
export const isProduction = env.NODE_ENV === 'production';
```

`DATABASE_URL` must be Neon's **pooled** host and `DIRECT_URL` the direct host.
Prisma uses the former at runtime and the latter for `migrate`, because migrations
need a session-level connection that PgBouncer's transaction pooling does not
provide.

---

## 3. Data model

### 3.1 Prisma schema

```prisma
// prisma/schema.prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider  = "postgresql"
  url       = env("DATABASE_URL")   // pooled
  directUrl = env("DIRECT_URL")     // migrations
}

/* ─────────────────────────── Identity ─────────────────────────── */

model User {
  id             String    @id @default(uuid()) @db.Uuid
  name           String
  email          String?   @unique                  // normalised lower-case
  phone          String?   @unique                  // E.164
  passwordHash   String?                            // null for Google-only accounts
  emailVerifiedAt DateTime?
  phoneVerifiedAt DateTime?
  avatarUrl      String?
  role           UserRole  @default(BUYER)
  status         UserStatus @default(ACTIVE)
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt

  identities   AuthIdentity[]
  sessions     Session[]
  carts        Cart[]
  orders       Order[]
  payments     Payment[]
  entitlements Entitlement[]
  receipts     Receipt[]

  @@index([createdAt])
  @@map("users")
}

enum UserRole   { BUYER ADMIN SUPPORT }
enum UserStatus { ACTIVE SUSPENDED DELETED }

/// One row per way a user can prove who they are.
/// A Google sign-in for an email that already has a password account links here
/// rather than creating a second User (SRS FR-4.10).
model AuthIdentity {
  id                String       @id @default(uuid()) @db.Uuid
  userId            String       @db.Uuid
  provider          AuthProvider
  providerAccountId String                        // Google `sub`, or the user id for PASSWORD
  createdAt         DateTime     @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([provider, providerAccountId])
  @@index([userId])
  @@map("auth_identities")
}

enum AuthProvider { PASSWORD GOOGLE }

/// A refresh-token family. Rotation replaces the row; reuse of a rotated token
/// revokes every row sharing `familyId` (SRS FR-4.19).
model Session {
  id           String    @id @default(uuid()) @db.Uuid
  userId       String    @db.Uuid
  familyId     String    @db.Uuid
  tokenHash    String    @unique                 // sha256 of the opaque token
  userAgent    String?
  ipAddress    String?
  expiresAt    DateTime
  rotatedAt    DateTime?
  revokedAt    DateTime?
  createdAt    DateTime  @default(now())

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, revokedAt])
  @@index([familyId])
  @@index([expiresAt])
  @@map("sessions")
}

/// `identifier`, not `phone`: this table backs phone verification, where it
/// holds an E.164 number, and password reset, where it holds whichever of email
/// or phone the buyer used. One table because the expiry, attempt-counting and
/// single-use consumption rules are identical — and a second copy of those
/// rules is the copy that would drift.
///
/// `codeHash` is unique because a reset token arrives on its own, with no
/// identifier alongside it: the link carries everything, so the lookup has to be
/// by hash.
model OtpChallenge {
  id         String   @id @default(uuid()) @db.Uuid
  identifier String
  codeHash   String   @unique
  purpose    OtpPurpose
  attempts   Int      @default(0)
  consumedAt DateTime?
  expiresAt  DateTime
  createdAt  DateTime @default(now())

  @@index([identifier, purpose, expiresAt])
  @@map("otp_challenges")
}

enum OtpPurpose { PHONE_VERIFY PASSWORD_RESET }

/* ─────────────────────────── Catalogue ────────────────────────── */

model Category {
  id        String   @id @default(uuid()) @db.Uuid
  name      String   @unique      // MUST be one of the frontend's ten CATEGORIES
  slug      String   @unique
  sortOrder Int      @default(0)
  prompts   Prompt[]

  @@map("categories")
}

model Creator {
  id        String   @id @default(uuid()) @db.Uuid
  name      String   @unique
  slug      String   @unique
  bio       String?
  prompts   Prompt[]

  @@map("creators")
}

/// The saleable good. `promptText` is the product; `previewText` is the shop window.
/// No query outside EntitlementService.releaseText may select `promptText`.
model Prompt {
  id           String       @id @default(uuid()) @db.Uuid
  slug         String       @unique
  title        String
  categoryId   String       @db.Uuid
  creatorId    String       @db.Uuid
  priceMinor   Int                                  // paise; CHECK >= 0
  currency     Currency     @default(INR)
  outputType   OutputType
  aspect       Aspect
  model        String                               // "Midjourney v6"
  tokens       Int
  promptText   String       @db.Text                // NEVER projected into a Listing
  previewText  String       @db.Text                // derived, ≤140 chars, word boundary
  posterUrl    String?
  mediaUrl     String?
  status       PromptStatus @default(DRAFT)
  publishedAt  DateTime?
  createdAt    DateTime     @default(now())
  updatedAt    DateTime     @updatedAt

  category     Category      @relation(fields: [categoryId], references: [id])
  creator      Creator       @relation(fields: [creatorId], references: [id])
  cartItems    CartItem[]
  orderLines   OrderLine[]
  entitlements Entitlement[]

  @@index([status, publishedAt(sort: Desc), id])
  @@index([categoryId, status])
  @@index([priceMinor])
  @@map("prompts")
}

enum PromptStatus { DRAFT PUBLISHED ARCHIVED }
enum OutputType   { IMAGE VIDEO GIF }
enum Aspect       { R3_4 R1_1 R4_3 R2_3 R16_9 R9_16 }   // mapped to "3/4" … at the boundary
enum Currency     { INR USD EUR GBP AED SGD }

/* ───────────────────────────── Cart ───────────────────────────── */

/// Exactly one of userId / guestToken is set — enforced by a CHECK constraint
/// added in migration (Prisma cannot express it).
model Cart {
  id         String     @id @default(uuid()) @db.Uuid
  userId     String?    @unique @db.Uuid
  guestToken String?    @unique
  currency   Currency   @default(INR)
  expiresAt  DateTime?                        // guests only; null for user carts
  createdAt  DateTime   @default(now())
  updatedAt  DateTime   @updatedAt

  user  User       @relation(fields: [userId], references: [id], onDelete: Cascade)
  items CartItem[]

  @@index([expiresAt])
  @@map("carts")
}

model CartItem {
  id             String   @id @default(uuid()) @db.Uuid
  cartId         String   @db.Uuid
  promptId       String   @db.Uuid
  unitPriceMinor Int                       // snapshot at add-time; display only
  addedAt        DateTime @default(now())

  cart   Cart   @relation(fields: [cartId], references: [id], onDelete: Cascade)
  prompt Prompt @relation(fields: [promptId], references: [id], onDelete: Cascade)

  @@unique([cartId, promptId])              // the cart is a set (SRS FR-3.5)
  @@map("cart_items")
}

/* ──────────────────────── Orders & payments ───────────────────── */

model Order {
  id            String      @id @default(uuid()) @db.Uuid
  orderNumber   String      @unique          // ORD-2026-000123
  userId        String      @db.Uuid
  status        OrderStatus @default(PENDING)
  subtotalMinor Int
  taxMinor      Int         @default(0)      // 0 in Phase 1; column exists so GST is a rule change
  totalMinor    Int
  currency      Currency
  expiresAt     DateTime                     // now + 30 min (SRS FR-5.8)
  paidAt        DateTime?
  createdAt     DateTime    @default(now())
  updatedAt     DateTime    @updatedAt

  user     User        @relation(fields: [userId], references: [id])
  lines    OrderLine[]
  payments Payment[]
  receipt  Receipt?

  @@index([userId, createdAt(sort: Desc)])
  @@index([status, expiresAt])
  @@map("orders")
}

enum OrderStatus { PENDING AWAITING_PAYMENT PAID CANCELLED EXPIRED }

/// Title and price are snapshotted. A later catalogue edit must not rewrite
/// history on a paid order or its receipt (BRL-15).
model OrderLine {
  id             String @id @default(uuid()) @db.Uuid
  orderId        String @db.Uuid
  promptId       String @db.Uuid
  titleSnapshot  String
  unitPriceMinor Int

  order  Order  @relation(fields: [orderId], references: [id], onDelete: Cascade)
  prompt Prompt @relation(fields: [promptId], references: [id])

  @@unique([orderId, promptId])
  @@map("order_lines")
}

model Payment {
  id               String        @id @default(uuid()) @db.Uuid
  orderId          String        @db.Uuid
  userId           String        @db.Uuid
  gateway          GatewayId
  gatewayReference String                        // provider's own id
  status           PaymentStatus @default(CREATED)
  methodType       MethodType
  amountMinor      Int                           // == order.totalMinor, always
  currency         Currency
  idempotencyKey   String
  failureCode      String?
  failureMessage   String?
  settledAt        DateTime?
  createdAt        DateTime      @default(now())
  updatedAt        DateTime      @updatedAt

  order   Order          @relation(fields: [orderId], references: [id])
  user    User           @relation(fields: [userId], references: [id])
  events  PaymentEvent[]
  refunds Refund[]
  receipt Receipt?

  @@unique([gateway, gatewayReference])
  @@index([userId, createdAt(sort: Desc)])
  @@index([status, createdAt])                   // reconciliation sweep
  @@index([orderId])
  @@map("payments")
}

enum GatewayId     { STRIPE RAZORPAY PAYPAL CASHFREE }
enum MethodType    { CARD UPI NETBANKING WALLET PAYPAL_ACCOUNT BANK_TRANSFER }
enum PaymentStatus {
  CREATED REQUIRES_ACTION PROCESSING SUCCEEDED FAILED CANCELLED REFUNDED PARTIALLY_REFUNDED
}

/// Append-only. Never updated, never deleted (BRL-14).
model PaymentEvent {
  id         String         @id @default(uuid()) @db.Uuid
  paymentId  String         @db.Uuid
  fromStatus PaymentStatus?
  toStatus   PaymentStatus
  source     EventSource
  rawPayload Json?
  createdAt  DateTime       @default(now())

  payment Payment @relation(fields: [paymentId], references: [id], onDelete: Cascade)

  @@index([paymentId, createdAt])
  @@map("payment_events")
}

enum EventSource { API WEBHOOK POLL RECONCILIATION ADMIN }

model Refund {
  id               String       @id @default(uuid()) @db.Uuid
  paymentId        String       @db.Uuid
  gatewayReference String
  status           RefundStatus @default(PENDING)
  amountMinor      Int
  currency         Currency
  reason           RefundReason
  idempotencyKey   String       @unique
  initiatedBy      String       @db.Uuid
  createdAt        DateTime     @default(now())
  updatedAt        DateTime     @updatedAt

  payment Payment @relation(fields: [paymentId], references: [id])

  @@index([paymentId])
  @@map("refunds")
}

enum RefundStatus { PENDING SUCCEEDED FAILED }
enum RefundReason { REQUESTED_BY_CUSTOMER DUPLICATE FRAUDULENT OTHER }

/* ────────────────────── Ownership & records ───────────────────── */

/// The library. The unique constraint is the whole anti-duplication story:
/// a replayed webhook cannot grant twice (SRS FR-6.8).
model Entitlement {
  id         String   @id @default(uuid()) @db.Uuid
  userId     String   @db.Uuid
  promptId   String   @db.Uuid
  orderId    String   @db.Uuid
  paymentId  String   @db.Uuid
  grantedAt  DateTime @default(now())

  user   User   @relation(fields: [userId], references: [id], onDelete: Cascade)
  prompt Prompt @relation(fields: [promptId], references: [id])

  @@unique([userId, promptId])
  @@index([userId, grantedAt(sort: Desc)])
  @@map("entitlements")
}

/// One per settled payment (BRL-7). Immutable after insert (BRL-14).
model Receipt {
  id               String   @id @default(uuid()) @db.Uuid
  number           String   @unique        // AIP-2026-0007
  paymentId        String   @unique @db.Uuid
  orderId          String   @unique @db.Uuid
  userId           String   @db.Uuid
  gateway          GatewayId
  gatewayReference String
  methodType       MethodType
  customerName     String
  customerEmail    String
  totalMinor       Int
  currency         Currency
  issuedAt         DateTime @default(now())
  pdfKey           String?                 // S3 key; null until the worker runs
  pdfGeneratedAt   DateTime?

  payment Payment @relation(fields: [paymentId], references: [id])
  order   Order   @relation(fields: [orderId], references: [id])
  user    User    @relation(fields: [userId], references: [id])

  @@index([userId, issuedAt(sort: Desc)])
  @@map("receipts")
}

/* ───────────────────────── Infrastructure ─────────────────────── */

model IdempotencyRecord {
  key            String   @id
  userId         String?  @db.Uuid
  endpoint       String
  requestHash    String                    // sha256 of the canonical body
  state          IdempotencyState @default(IN_PROGRESS)
  responseStatus Int?
  responseBody   Json?
  createdAt      DateTime @default(now())
  expiresAt      DateTime

  @@index([expiresAt])
  @@map("idempotency_records")
}

enum IdempotencyState { IN_PROGRESS COMPLETED }

model WebhookEvent {
  id          String   @id @default(uuid()) @db.Uuid
  gateway     GatewayId
  eventId     String                       // provider's event id
  eventType   String
  payload     Json
  status      WebhookStatus @default(RECEIVED)
  error       String?
  receivedAt  DateTime @default(now())
  processedAt DateTime?

  @@unique([gateway, eventId])             // replay is a no-op (SRS FR-5.33)
  @@index([status, receivedAt])
  @@map("webhook_events")
}

enum WebhookStatus { RECEIVED PROCESSED IGNORED FAILED MISMATCHED }

model AuditLog {
  id         String   @id @default(uuid()) @db.Uuid
  actorId    String?  @db.Uuid
  action     String
  entityType String
  entityId   String
  metadata   Json?
  ipAddress  String?
  createdAt  DateTime @default(now())

  @@index([entityType, entityId])
  @@index([actorId, createdAt])
  @@map("audit_logs")
}
```

### 3.2 Raw SQL added by migration

Prisma cannot express these; they go in a hand-written migration and they are
where several business rules actually live.

> **Correction, applied in code.** This section originally specified a stored
> generated `search_vector` column. It is an **expression index** instead,
> because Prisma can neither represent a generated column nor ignore one: every
> `prisma migrate dev` offered to drop the generation expression, and declaring
> the column as `Unsupported("tsvector")` made it worse. The expression index
> produces the same query plan and leaves the table shape untouched, so
> `migrate dev` now reports "Already in sync".
>
> The partition that settles this class of problem for good: **anything Prisma
> can represent lives in `schema.prisma`** — which is where the trigram index
> below now is — and only genuinely non-representable objects live in the
> hand-written migration.
>
> The expression appears twice: here, and as `SEARCH_VECTOR_SQL` in
> `prompt.repository.ts`. The two must match exactly, or the planner ignores the
> index and every search becomes a sequential scan of the catalogue.

```sql
-- Search: title A, model B, preview C, promptText D.
-- promptText is indexed so a buyer can find a prompt by what it says (SRS FR-1.11)
-- while FR-1.12 forbids ever returning a snippet of it.
CREATE INDEX prompts_search_idx ON prompts USING GIN ((
     setweight(to_tsvector('english', coalesce(title, '')),        'A')
  || setweight(to_tsvector('english', coalesce(model, '')),        'B')
  || setweight(to_tsvector('english', coalesce(preview_text, '')), 'C')
  || setweight(to_tsvector('english', coalesce(prompt_text, '')),  'D')
));
-- The trigram index on title lives in schema.prisma, not here — Prisma can
-- represent it, and anything Prisma can represent but does not know about is
-- reported as drift on every migration.

-- Money is never negative.
ALTER TABLE prompts     ADD CONSTRAINT prompts_price_nonneg     CHECK (price_minor >= 0);
ALTER TABLE orders      ADD CONSTRAINT orders_total_nonneg      CHECK (total_minor >= 0 AND subtotal_minor >= 0 AND tax_minor >= 0);
ALTER TABLE payments    ADD CONSTRAINT payments_amount_positive CHECK (amount_minor > 0);
ALTER TABLE order_lines ADD CONSTRAINT lines_price_nonneg       CHECK (unit_price_minor >= 0);

-- A cart belongs to a user or to a guest, never both, never neither.
ALTER TABLE carts ADD CONSTRAINT carts_owner_exclusive
  CHECK ((user_id IS NOT NULL AND guest_token IS NULL)
      OR (user_id IS NULL AND guest_token IS NOT NULL));

-- At most one live payment attempt per order (SRS FR-5.23).
CREATE UNIQUE INDEX payments_one_live_per_order
  ON payments (order_id)
  WHERE status IN ('CREATED', 'REQUIRES_ACTION', 'PROCESSING');

-- Receipt numbering: a sequence, not SELECT count(*). Gaps are acceptable;
-- collisions and reuse are not (SRS FR-7.4).
CREATE SEQUENCE receipt_number_seq_2026 START 1;

CREATE OR REPLACE FUNCTION next_receipt_number() RETURNS text AS $$
DECLARE
  y   text := to_char(now(), 'YYYY');
  seq text := 'receipt_number_seq_' || y;
  n   bigint;
BEGIN
  EXECUTE format('CREATE SEQUENCE IF NOT EXISTS %I START 1', seq);
  EXECUTE format('SELECT nextval(%L)', seq) INTO n;
  RETURN 'AIP-' || y || '-' || lpad(n::text, 4, '0');
END;
$$ LANGUAGE plpgsql;

-- Financial history is append-only.
CREATE RULE payment_events_no_update AS ON UPDATE TO payment_events DO INSTEAD NOTHING;
CREATE RULE payment_events_no_delete AS ON DELETE TO payment_events DO INSTEAD NOTHING;
CREATE RULE receipts_no_delete       AS ON DELETE TO receipts       DO INSTEAD NOTHING;
```

---

## 4. Module designs

### 4.1 Catalogue

#### The projection boundary

```ts
// modules/catalogue/listing.mapper.ts
//
// The single place a Prompt becomes public. `promptText` is not in the select,
// so it is never loaded — this is a query-shape guarantee, not a delete-after-fetch.

export const LISTING_SELECT = {
  id: true, title: true, priceMinor: true, currency: true,
  outputType: true, aspect: true, model: true, tokens: true,
  previewText: true, posterUrl: true,
  category: { select: { name: true } },
  creator:  { select: { name: true } },
} as const;   // note the absence of promptText — deliberate and load-bearing

export function toListing(row: PromptListingRow): Listing {
  return {
    id: row.id,
    title: row.title,
    category: row.category.name,
    price: { amountMinor: row.priceMinor, currency: row.currency },
    creator: row.creator.name,
    outputType: row.outputType.toLowerCase() as 'image' | 'video' | 'gif',
    aspect: ASPECT_TO_WIRE[row.aspect],       // R16_9 → "16/9"
    model: row.model,
    tokens: row.tokens,
    previewText: row.previewText,
  };
}
```

The `Listing` type has no `promptText` member, so a future `...row` spread is a
compile error rather than a leak.

#### Preview derivation

```ts
// modules/catalogue/preview.ts — mirrors the frontend's toPreviewText
const PREVIEW_MAX = 140;

export function toPreviewText(promptText: string): string {
  const collapsed = promptText.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= PREVIEW_MAX) return collapsed;
  const cut = collapsed.slice(0, PREVIEW_MAX);
  const boundary = cut.lastIndexOf(' ');
  return `${cut.slice(0, boundary > 0 ? boundary : PREVIEW_MAX).trimEnd()}…`;
}
```

`previewText` is written at insert/update time, not computed per request — the
generated `tsvector` needs it as a column, and a preview must never be a function
of a request parameter.

#### Listing query

```ts
// modules/catalogue/prompt.repository.ts
async function findMany(params: ListQuery): Promise<Page<Listing>> {
  const where: Prisma.PromptWhereInput = {
    status: 'PUBLISHED',
    ...(params.category      && { category: { name: params.category } }),
    ...(params.outputType    && { outputType: params.outputType }),
    ...(params.model         && { model: params.model }),
    ...(params.creator       && { creator: { name: params.creator } }),
    ...((params.minPrice !== undefined || params.maxPrice !== undefined) && {
      priceMinor: { gte: params.minPrice, lte: params.maxPrice },
    }),
  };

  // Search uses raw SQL because Prisma cannot express ts_rank over a generated column.
  // Ordering ALWAYS ends in `id` so pagination is stable (SRS FR-1.15).
  if (params.query) {
    const ids = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM prompts
      WHERE status = 'PUBLISHED'
        AND search_vector @@ websearch_to_tsquery('english', ${params.query})
      ORDER BY ts_rank(search_vector, websearch_to_tsquery('english', ${params.query})) DESC,
               published_at DESC, id ASC
      LIMIT ${params.pageSize} OFFSET ${(params.page - 1) * params.pageSize}
    `;
    // …hydrate with LISTING_SELECT, preserving rank order
  }

  const [rows, totalItems] = await prisma.$transaction([
    prisma.prompt.findMany({ where, select: LISTING_SELECT, orderBy: ORDER_BY[params.sort],
                             skip: (params.page - 1) * params.pageSize, take: params.pageSize }),
    prisma.prompt.count({ where }),
  ]);
  return { items: rows.map(toListing), page: pageMeta(params, totalItems) };
}
```

`websearch_to_tsquery` is chosen over `plainto_tsquery` so a user can type
`"golden hour" -portrait` and get what they expect, without the endpoint ever
having to parse query syntax itself.

### 4.2 Identity

#### Token service

```ts
// modules/identity/token.service.ts

export async function issueSession(user: User, ctx: RequestContext) {
  const familyId = randomUUID();
  return mintPair(user, familyId, ctx);
}

async function mintPair(user: User, familyId: string, ctx: RequestContext) {
  const sid = randomUUID();

  // No email, no name, and above all no entitlements. Ownership is a database
  // read on every request (SRS FR-6.3); a token claim could not be revoked.
  const accessToken = jwt.sign(
    { sub: user.id, sid, role: user.role },
    env.JWT_PRIVATE_KEY,
    { algorithm: 'RS256', expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
      issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE },
  );

  const refreshToken = base64url(randomBytes(32));
  await sessionRepository.create({
    id: sid, userId: user.id, familyId,
    tokenHash: sha256(refreshToken),
    userAgent: ctx.userAgent, ipAddress: ctx.ip,
    expiresAt: addDays(new Date(), env.REFRESH_TOKEN_TTL_DAYS),
  });

  return { accessToken, refreshToken, expiresIn: env.ACCESS_TOKEN_TTL_SECONDS };
}

/**
 * Rotation with reuse detection.
 *
 * Presenting a token that was already rotated means one of two things: a replay
 * attack, or a stolen token racing the legitimate holder. Both are answered the
 * same way — kill the entire family and make everyone log in again. A false
 * positive costs one login; a false negative costs an account.
 */
export async function rotate(presented: string, ctx: RequestContext) {
  const session = await sessionRepository.findByHash(sha256(presented));
  if (!session) throw new UnauthorizedError('invalid_refresh_token');

  if (session.rotatedAt || session.revokedAt) {
    await sessionRepository.revokeFamily(session.familyId);
    logger.warn({ userId: session.userId, familyId: session.familyId },
                'refresh token reuse detected; family revoked');
    throw new UnauthorizedError('invalid_refresh_token');
  }
  if (session.expiresAt < new Date()) throw new UnauthorizedError('refresh_token_expired');

  await sessionRepository.markRotated(session.id);
  return mintPair(await userRepository.byId(session.userId), session.familyId, ctx);
}
```

Cookie settings, fixed:

```ts
res.cookie('pm_refresh', refreshToken, {
  httpOnly: true,
  secure: isProduction,
  sameSite: 'lax',            // 'lax' survives the provider redirect return; 'strict' would not
  domain: env.COOKIE_DOMAIN,
  path: '/api/v1/auth',       // narrowest path that still reaches refresh and logout
  maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
});
```

#### Google sign-in

```ts
// modules/identity/google.client.ts
const client = new OAuth2Client(env.GOOGLE_CLIENT_ID);

export async function verifyGoogleIdToken(idToken: string) {
  const ticket = await client.verifyIdToken({ idToken, audience: env.GOOGLE_CLIENT_ID });
  const payload = ticket.getPayload();
  if (!payload?.sub)            throw new UnauthorizedError('invalid_google_token');
  if (!payload.email)           throw new UnauthorizedError('google_email_missing');
  if (!payload.email_verified)  throw new UnauthorizedError('google_email_unverified');
  return { sub: payload.sub, email: payload.email.toLowerCase(),
           name: payload.name ?? payload.email, picture: payload.picture };
}
```

```ts
// modules/identity/auth.service.ts — link, do not duplicate (SRS FR-4.10)
export async function signInWithGoogle(idToken: string, ctx: RequestContext) {
  const g = await verifyGoogleIdToken(idToken);

  const user = await withTransaction(async (tx) => {
    const existingIdentity = await tx.authIdentity.findUnique({
      where: { provider_providerAccountId: { provider: 'GOOGLE', providerAccountId: g.sub } },
      include: { user: true },
    });
    if (existingIdentity) return existingIdentity.user;

    const byEmail = await tx.user.findUnique({ where: { email: g.email } });
    if (byEmail) {
      // Same person, second proof of identity. Attach it.
      await tx.authIdentity.create({
        data: { userId: byEmail.id, provider: 'GOOGLE', providerAccountId: g.sub },
      });
      return byEmail;
    }

    const created = await tx.user.create({
      data: { name: g.name, email: g.email, avatarUrl: g.picture,
              emailVerifiedAt: new Date(),
              identities: { create: { provider: 'GOOGLE', providerAccountId: g.sub } } },
    });
    return created;
  });

  const tokens = await issueSession(user, ctx);
  await mergeGuestCart(user.id, ctx.guestCartToken);   // never allowed to fail the login
  return { user, ...tokens };
}
```

### 4.3 Cart

```ts
// modules/cart/cart-resolver.ts
//
// The one place that decides whose cart this is. A user cart always wins over a
// cookie, so a stale guest cookie on a logged-in browser can never divert a line.
export async function resolveCart(req: Request, opts: { create: boolean }) {
  if (req.user) return cartRepository.findOrCreateForUser(req.user.id);

  const token = req.cookies['pm_cart'];
  if (token) {
    const cart = await cartRepository.findByGuestToken(token);
    if (cart) return cart;
  }
  if (!opts.create) return emptyCart();

  const fresh = await cartRepository.createGuest({
    guestToken: base64url(randomBytes(24)),
    expiresAt: addDays(new Date(), 30),
  });
  res.cookie('pm_cart', fresh.guestToken, {
    httpOnly: true, secure: isProduction, sameSite: 'lax',
    domain: env.COOKIE_DOMAIN, path: '/', maxAge: 30 * 86_400_000,
  });
  return fresh;
}
```

```ts
// modules/cart/cart-merge.ts
//
// Called after every successful login and signup. Best-effort by design
// (SRS FR-3.17): losing a cart line costs the buyer seconds, failing their
// login costs the sale.
export async function mergeGuestCart(userId: string, guestToken?: string): Promise<void> {
  if (!guestToken) return;
  try {
    await withTransaction(async (tx) => {
      const guest = await tx.cart.findUnique({ where: { guestToken }, include: { items: true } });
      if (!guest || guest.items.length === 0) return;

      const userCart = await findOrCreateUserCart(tx, userId);
      const owned = new Set(
        (await tx.entitlement.findMany({ where: { userId }, select: { promptId: true } }))
          .map((e) => e.promptId),
      );

      for (const item of guest.items) {
        if (owned.has(item.promptId)) continue;                 // already bought it
        const prompt = await tx.prompt.findUnique({
          where: { id: item.promptId }, select: { priceMinor: true, status: true },
        });
        if (!prompt || prompt.status !== 'PUBLISHED') continue;  // delisted meanwhile

        await tx.cartItem.upsert({
          where: { cartId_promptId: { cartId: userCart.id, promptId: item.promptId } },
          create: { cartId: userCart.id, promptId: item.promptId,
                    unitPriceMinor: prompt.priceMinor },        // re-read, never trusted from the guest row
          update: { unitPriceMinor: prompt.priceMinor },
        });
      }
      await tx.cart.delete({ where: { id: guest.id } });
    });
  } catch (cause) {
    logger.error({ userId, cause }, 'guest cart merge failed; login proceeds');
  }
}
```

### 4.4 Checkout — where server pricing is enforced

```ts
// modules/checkout/checkout.service.ts
export async function createCheckoutSession(userId: string): Promise<CheckoutSession> {
  return withTransaction(async (tx) => {
    // Reuse a live session for an unchanged cart rather than piling up orders (FR-5.9).
    const live = await tx.order.findFirst({
      where: { userId, status: { in: ['PENDING', 'AWAITING_PAYMENT'] }, expiresAt: { gt: new Date() } },
      include: { lines: true },
    });

    const cart = await tx.cart.findUnique({ where: { userId }, include: { items: true } });
    if (!cart || cart.items.length === 0) throw new UnprocessableError('cart_empty');

    if (live && sameLineSet(live.lines, cart.items)) return toSession(live);

    const owned = new Set(
      (await tx.entitlement.findMany({ where: { userId }, select: { promptId: true } }))
        .map((e) => e.promptId),
    );

    // ── BRL-2 lives here. Prices come from the catalogue, now, not from the
    //    cart snapshot and never from the client.
    const prompts = await tx.prompt.findMany({
      where: { id: { in: cart.items.map((i) => i.promptId) }, status: 'PUBLISHED' },
      select: { id: true, title: true, priceMinor: true, currency: true },
    });

    const dropped: DroppedLine[] = [];
    const lines = prompts.flatMap((p) => {
      if (owned.has(p.id)) { dropped.push({ promptId: p.id, reason: 'already_owned' }); return []; }
      return [{ promptId: p.id, titleSnapshot: p.title, unitPriceMinor: p.priceMinor }];
    });
    for (const item of cart.items) {
      if (!prompts.some((p) => p.id === item.promptId)) {
        dropped.push({ promptId: item.promptId, reason: 'unavailable' });
      }
    }
    if (lines.length === 0) throw new UnprocessableError('already_owned');

    const currency = prompts[0]!.currency;
    if (prompts.some((p) => p.currency !== currency)) {
      throw new UnprocessableError('mixed_currency_cart');       // FR-3.14
    }

    const subtotalMinor = lines.reduce((sum, l) => sum + l.unitPriceMinor, 0);
    const taxMinor = 0;                                          // Phase 1

    const order = await tx.order.create({
      data: {
        orderNumber: await nextOrderNumber(tx),
        userId, status: 'PENDING',
        subtotalMinor, taxMinor, totalMinor: subtotalMinor + taxMinor, currency,
        expiresAt: addMinutes(new Date(), 30),
        lines: { create: lines },
      },
      include: { lines: true },
    });

    return { ...toSession(order), droppedLines: dropped };
  });
}
```

### 4.5 Payment state machine

> **One vocabulary above the repository.** The status names in this section and
> the next four are written in UPPER_SNAKE because that is Prisma's enum
> convention, but everything in `src/modules/payments/` above
> `payment.repository.ts` speaks the canonical lower_snake vocabulary from
> `@domain/payment` — the same words the frontend uses, and the same words that
> go on the wire. `payment.repository.ts` translates at the Prisma boundary and
> is the only file that holds both.
>
> The transition table itself is unchanged; only the casing differs.

```ts
// modules/payments/payment-machine.ts
//
// Mirrors src/payments/orchestration/payment-machine.ts in the frontend, and is
// the server-side authority. An illegal transition is rejected, never applied
// (SRS FR-5.29).

const LEGAL: Record<PaymentStatus, readonly PaymentStatus[]> = {
  CREATED:            ['REQUIRES_ACTION', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED'],
  REQUIRES_ACTION:    ['PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED'],
  PROCESSING:         ['SUCCEEDED', 'FAILED', 'CANCELLED'],
  SUCCEEDED:          ['REFUNDED', 'PARTIALLY_REFUNDED'],
  PARTIALLY_REFUNDED: ['REFUNDED'],
  FAILED:             [],
  CANCELLED:          [],
  REFUNDED:           [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return LEGAL[from].includes(to);
}

export function assertTransition(from: PaymentStatus, to: PaymentStatus): void {
  if (from === to) return;                       // idempotent re-delivery (FR-5.30)
  if (!canTransition(from, to)) {
    throw new ConflictError('illegal_payment_transition', { from, to });
  }
}
```

| From \ To | REQUIRES_ACTION | PROCESSING | SUCCEEDED | FAILED | CANCELLED | REFUNDED | PARTIALLY_REFUNDED |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| **CREATED** | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ |
| **REQUIRES_ACTION** | — | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ |
| **PROCESSING** | ❌ | — | ✅ | ✅ | ✅ | ❌ | ❌ |
| **SUCCEEDED** | ❌ | ❌ | — | ❌ | ❌ | ✅ | ✅ |
| **PARTIALLY_REFUNDED** | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | — |
| **FAILED / CANCELLED / REFUNDED** | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |

Note that `PROCESSING → REQUIRES_ACTION` is illegal: once a provider has taken
the money in hand, it does not go back to asking the user for something. A
provider payload claiming otherwise is a bug or an attack, and is recorded as a
mismatch rather than applied.

### 4.6 Payment creation and idempotency

```ts
// platform/middleware/idempotency.ts
//
// Two requests with one key must produce one charge (BRL-9). The record is
// written BEFORE the provider is called, so a crash mid-flight leaves an
// IN_PROGRESS marker rather than an unrecorded charge.
export function idempotent(endpoint: string): RequestHandler {
  return asyncHandler(async (req, res, next) => {
    const key = req.header('Idempotency-Key');
    if (!key) throw new ValidationError('idempotency_key_required');

    const requestHash = sha256(canonicalJson(req.body));

    const existing = await idempotencyRepository.get(key);
    if (existing) {
      if (existing.requestHash !== requestHash) throw new ConflictError('idempotency_key_reuse');
      if (existing.state === 'IN_PROGRESS')     throw new ConflictError('request_in_progress');
      return res.status(existing.responseStatus!).json(existing.responseBody);   // FR-5.18
    }

    try {
      await idempotencyRepository.begin({
        key, userId: req.user?.id, endpoint, requestHash,
        expiresAt: addHours(new Date(), 24),
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictError('request_in_progress');  // lost the race
      throw e;
    }

    captureResponse(res, async (status, body) => {
      if (status < 500) await idempotencyRepository.complete(key, status, body);
      else              await idempotencyRepository.discard(key);   // 5xx may be retried
    });
    next();
  });
}
```

```ts
// modules/payments/payment.service.ts
export async function createPayment(input: {
  userId: string; gateway: GatewayId; request: PaymentRequestDto; idempotencyKey: string;
}): Promise<{ payment: Payment; providerPayload: unknown }> {

  // Scoped by userId in the query itself — a foreign order is a 404, never a 403 (FR-4.30).
  const order = await orderRepository.findForUser(input.request.orderId, input.userId);
  if (!order) throw new NotFoundError('order_not_found');
  if (order.expiresAt < new Date()) throw new GoneError('order_expired');
  if (order.status === 'PAID')      throw new ConflictError('order_already_paid');

  // ── BRL-2. The client named an amount; we do not use it.
  if (input.request.amount.amountMinor !== order.totalMinor) {
    logger.warn({
      orderId: order.id, userId: input.userId,
      clientAmount: input.request.amount.amountMinor, serverAmount: order.totalMinor,
    }, 'client amount differs from server order total; charging server total');
  }
  const charge = { amountMinor: order.totalMinor, currency: order.currency };

  const gateway = gatewayRegistry.get(input.gateway);
  if (!gateway.supports({ method: input.request.methodType, currency: charge.currency })) {
    throw new UnprocessableError('method_not_supported');
  }

  // Written before the provider is called (HLD §5.3). A crash after this point
  // leaves a CREATED row that reconciliation resolves.
  const payment = await paymentRepository.create({
    orderId: order.id, userId: input.userId, gateway: input.gateway,
    gatewayReference: '', status: 'CREATED',
    methodType: input.request.methodType,
    amountMinor: charge.amountMinor, currency: charge.currency,
    idempotencyKey: input.idempotencyKey,
  });   // partial unique index rejects a second live attempt → 409 payment_in_progress

  const result = await gateway.createPayment({
    amount: charge,
    methodType: input.request.methodType,
    reference: payment.id,
    returnUrl: input.request.returnUrl,
    customer: await customerFor(input.userId),
    metadata: { ...input.request.metadata, orderId: order.id, paymentId: payment.id },
    idempotencyKey: input.idempotencyKey,
  });

  await paymentRepository.attachReference(payment.id, result.gatewayReference);
  await transitionTo(payment, result.status, 'API', result.raw);
  await orderRepository.setStatus(order.id, 'AWAITING_PAYMENT');

  return { payment: { ...payment, gatewayReference: result.gatewayReference }, providerPayload: result.raw };
}
```

### 4.7 Webhooks and settlement — the transaction

```ts
// modules/payments/webhook.routes.ts
// raw body is preserved for signature verification (SRS FR-5.32, FR-5.34)
router.post('/webhooks/:gateway',
  express.raw({ type: '*/*', limit: '1mb' }),
  asyncHandler(async (req, res) => {
    const gateway = gatewayRegistry.get(parseGatewayId(req.params.gateway));

    const verified = gateway.verifyWebhook(req.body as Buffer, req.headers);
    if (!verified.valid) {
      logger.warn({ gateway: gateway.id }, 'webhook signature verification failed');
      return res.status(400).json({ error: { code: 'invalid_signature' } });
    }

    // Acknowledge fast; do the work behind the dedupe record (FR-5.35).
    const inserted = await webhookRepository.recordOnce({
      gateway: gateway.id, eventId: verified.eventId,
      eventType: verified.eventType, payload: verified.event,
    });
    if (!inserted) return res.status(200).json({ received: true, duplicate: true });   // FR-5.33

    res.status(200).json({ received: true });
    await processWebhook(gateway.id, verified).catch((cause) =>
      logger.error({ cause, eventId: verified.eventId }, 'webhook processing failed'));
  }),
);
```

```ts
// modules/payments/settlement.service.ts
//
// The heart of the system. Settlement, entitlement grant and receipt issue are
// one transaction: there is no instant in which money has moved and the buyer
// owns nothing (SRS FR-6.7, FR-7.2).

// Returns whether THIS call settled the payment. The caller needs to know:
// `false` covers both "already settled" and "refused over an amount mismatch",
// and a webhook route that assumed success stamps PROCESSED over the MISMATCHED
// verdict recorded a moment earlier — erasing the one signal an operator has
// that a provider disagreed with us about money. (Found by the integration
// suite; the original signature was `Promise<void>`.)
export async function settlePayment(paymentId: string, evidence: ProviderEvidence): Promise<boolean> {
  await withTransaction(async (tx) => {
    // Row lock: a webhook and the reconciliation job may arrive together.
    const [payment] = await tx.$queryRaw<PaymentRow[]>`
      SELECT * FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
    if (!payment) throw new NotFoundError('payment_not_found');

    if (payment.status === 'SUCCEEDED') return;                    // idempotent (FR-5.30)
    assertTransition(payment.status, 'SUCCEEDED');

    // FR-5.36 — the provider must agree with our own record about the money.
    if (evidence.amountMinor !== payment.amountMinor || evidence.currency !== payment.currency) {
      await tx.webhookEvent.updateMany({
        where: { gateway: payment.gateway, eventId: evidence.eventId },
        data: { status: 'MISMATCHED', error: 'amount or currency mismatch' },
      });
      await tx.paymentEvent.create({
        data: { paymentId, fromStatus: payment.status, toStatus: payment.status,
                source: 'WEBHOOK', rawPayload: evidence.raw },
      });
      alerts.paymentAmountMismatch({ paymentId, expected: payment.amountMinor, got: evidence.amountMinor });
      return;                                                      // recorded, not settled
    }

    const order = await tx.order.findUniqueOrThrow({
      where: { id: payment.orderId }, include: { lines: true },
    });

    await tx.payment.update({
      where: { id: paymentId },
      data: { status: 'SUCCEEDED', settledAt: new Date(),
              gatewayReference: evidence.gatewayReference ?? payment.gatewayReference },
    });
    await tx.paymentEvent.create({
      data: { paymentId, fromStatus: payment.status, toStatus: 'SUCCEEDED',
              source: 'WEBHOOK', rawPayload: evidence.raw },
    });
    await tx.order.update({
      where: { id: order.id }, data: { status: 'PAID', paidAt: new Date() },
    });

    // Ownership. The unique constraint makes a replay a no-op (FR-6.8).
    for (const line of order.lines) {
      await tx.entitlement.upsert({
        where: { userId_promptId: { userId: order.userId, promptId: line.promptId } },
        create: { userId: order.userId, promptId: line.promptId,
                  orderId: order.id, paymentId },
        update: {},
      });
    }

    // One receipt per payment (BRL-7). The @unique on paymentId makes a second
    // one impossible even if this code were called twice.
    const user = await tx.user.findUniqueOrThrow({ where: { id: order.userId } });
    const [{ next_receipt_number: number }] =
      await tx.$queryRaw<{ next_receipt_number: string }[]>`SELECT next_receipt_number()`;

    await tx.receipt.create({
      data: {
        number, paymentId, orderId: order.id, userId: order.userId,
        gateway: payment.gateway, gatewayReference: evidence.gatewayReference ?? payment.gatewayReference,
        methodType: payment.methodType,
        customerName: user.name, customerEmail: user.email ?? '',
        totalMinor: payment.amountMinor, currency: payment.currency,
      },
    });

    // The cart's job is done.
    await tx.cartItem.deleteMany({
      where: { cart: { userId: order.userId },
               promptId: { in: order.lines.map((l) => l.promptId) } },
    });
  });

  // Strictly after commit. A slow PDF or a bounced email must never roll back a
  // payment, so each step is caught and alerted rather than thrown: see
  // `post-settlement.ts`. Phase 1 runs them in-process; the BullMQ queue is the
  // drop-in replacement once volume warrants a worker.
  if (settled) await runPostSettlement(paymentId);
  return settled;
}
```

### 4.8 Gateway port and adapters

```ts
// modules/payments/gateways/gateway.port.ts
export interface GatewayPort {
  readonly id: GatewayId;
  readonly capabilities: { methods: readonly MethodType[]; currencies: readonly Currency[];
                           supportsPartialRefund: boolean; requiresHandoff: boolean };

  supports(c: { method: MethodType; currency: Currency }): boolean;
  createPayment(input: CreatePaymentInput): Promise<GatewayResult>;
  fetchStatus(gatewayReference: string): Promise<GatewayResult>;
  capture?(gatewayReference: string): Promise<GatewayResult>;
  verifyReturn?(payload: unknown): Promise<GatewayResult>;      // Razorpay/Cashfree signature return
  refund(input: RefundInput): Promise<RefundResult>;
  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders): VerifiedWebhook;
}

export interface GatewayResult {
  gatewayReference: string;
  status: PaymentStatus;          // already canonical — the adapter translates
  amountMinor: number;
  currency: Currency;
  raw: unknown;                   // provider-native payload, returned to the client verbatim
  failure?: { code: string; message: string };
}
```

```ts
// modules/payments/gateways/gateway.registry.ts
// Record<GatewayId, …> is exhaustive by type: adding an id without an adapter
// is a compile error. Same trick the frontend uses.
const ALL: Record<GatewayId, GatewayPort> = {
  STRIPE: stripeAdapter, RAZORPAY: razorpayAdapter,
  PAYPAL: paypalAdapter, CASHFREE: cashfreeAdapter,
};

const enabled = new Map(env.ENABLED_GATEWAYS.map((id) => [toEnum(id), ALL[toEnum(id)]]));

export const gatewayRegistry = {
  get(id: GatewayId): GatewayPort {
    const g = enabled.get(id);
    if (!g) throw new GatewayUnavailableError(`gateway_not_enabled:${id}`);
    return g;
  },
  list: () => [...enabled.values()],
};
```

Status translation, per provider — the table that keeps provider vocabulary out
of everything else:

| Canonical | Stripe `PaymentIntent.status` | Razorpay order/payment | PayPal order | Cashfree `order_status` |
|---|---|---|---|---|
| `CREATED` | `requires_payment_method` | `created` | `CREATED` | `ACTIVE` |
| `REQUIRES_ACTION` | `requires_action`, `requires_confirmation` | — | `APPROVED` (awaiting capture) | — |
| `PROCESSING` | `processing` | `attempted` | `PAYER_ACTION_REQUIRED` | `ACTIVE` after attempt |
| `SUCCEEDED` | `succeeded` | `paid` / `captured` | `COMPLETED` | `PAID` |
| `FAILED` | `canceled` with failure, `last_payment_error` | `failed` | `VOIDED` with failure | `FAILED` |
| `CANCELLED` | `canceled` | — | `VOIDED` | `CANCELLED` / `EXPIRED` |
| `REFUNDED` | refund event, full | refund full | refund full | refund full |

Razorpay and Cashfree return the amount in the same minor unit we use, so no
conversion. PayPal quotes decimal strings; the adapter converts with integer maths
only — `Math.round(parseFloat(value) * 100)` is prohibited, the adapter parses the
string on the decimal point.

### 4.9 Entitlement release — the paywall

```ts
// modules/entitlements/entitlement.service.ts

/**
 * The only function in the system that reads promptText for a caller.
 *
 * There is no cache in front of this, no token claim substituting for it, and no
 * admin override. Every call is an indexed read of one row (SRS FR-6.3).
 */
export async function releasePromptText(userId: string, promptId: string): Promise<UnlockedPrompt> {
  const entitlement = await prisma.entitlement.findUnique({
    where: { userId_promptId: { userId, promptId } },
    select: { id: true },
  });

  if (!entitlement) {
    logger.info({ userId, promptId, outcome: 'denied' }, 'entitlement check');   // FR-6.13
    throw new ForbiddenError('not_entitled');   // no text, not even in the message (FR-6.4)
  }

  const prompt = await prisma.prompt.findUnique({
    where: { id: promptId },
    select: { id: true, promptText: true },
  });
  if (!prompt) throw new NotFoundError('prompt_not_found');

  logger.info({ userId, promptId, outcome: 'granted' }, 'entitlement check');
  return { id: prompt.id, promptText: prompt.promptText };
}
```

```ts
// modules/entitlements/library.controller.ts — no promptText here (FR-6.12)
router.get('/prompts/:id/full',
  authenticate,                                   // 401 if absent
  rateLimit({ key: 'user', points: 60, duration: 60 }),   // FR-6.14
  asyncHandler(async (req, res) => {
    const unlocked = await releasePromptText(req.user.id, req.params.id);
    res.set('Cache-Control', 'private, no-store');        // FR-6.6
    res.json(unlocked);
  }),
);
```

### 4.10 Receipts

```ts
// modules/receipts/receipt-pdf.ts
//
// The layout is ported from the frontend's src/features/marketplace/lib/receipt-pdf.ts
// so the document a buyer already recognises does not change. It moves here
// because a financial record must be reproducible in seven years without a
// browser (SRS FR-7.11).

export async function renderReceiptPdf(receiptId: string): Promise<Buffer> { … }

export async function archiveReceiptPdf(paymentId: string): Promise<void> {
  const receipt = await receiptRepository.byPaymentId(paymentId);
  const pdf = await renderReceiptPdf(receipt.id);
  const key = `receipts/${receipt.issuedAt.getUTCFullYear()}/${receipt.number}.pdf`;
  await s3.putObject({ Bucket: env.S3_BUCKET_RECEIPTS, Key: key, Body: pdf,
                       ContentType: 'application/pdf', ServerSideEncryption: 'AES256' });
  await receiptRepository.attachPdf(receipt.id, key);
}
```

`GET /receipts/:number/pdf` waits for `pdfKey`; if the worker has not finished, it
renders synchronously and stores the result, so the buyer never sees "your receipt
is being prepared".

### 4.11 Reconciliation

```ts
// modules/payments/reconciliation.job.ts — every 15 minutes (SRS FR-5.37)
export async function reconcile(): Promise<void> {
  const stale = await paymentRepository.findNonTerminalOlderThan(minutesAgo(10), { limit: 200 });

  for (const payment of stale) {
    // A cross-container lock, so two tasks do not both poke the provider.
    const lock = await redis.acquire(`recon:${payment.id}`, 30_000);
    if (!lock) continue;
    try {
      const gateway = gatewayRegistry.get(payment.gateway);
      const result = await gateway.fetchStatus(payment.gatewayReference);

      if (result.status === 'SUCCEEDED') {
        await settlePayment(payment.id, toEvidence(result, 'RECONCILIATION'));
      } else if (result.status !== payment.status && canTransition(payment.status, result.status)) {
        await transitionTo(payment, result.status, 'RECONCILIATION', result.raw);
      }

      if (hoursSince(payment.createdAt) >= 24) {
        await transitionTo(payment, 'FAILED', 'RECONCILIATION',
                           { failureCode: 'expired_unsettled' });          // FR-5.38
        alerts.paymentExpiredUnsettled(payment.id);
      }
    } finally {
      await lock.release();
    }
  }
}
```

---

## 5. Cross-cutting implementation

### 5.1 Error handler — the only place an error becomes a response

```ts
// platform/errors/error-handler.ts
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const requestId = requestContext.get()?.requestId ?? 'unknown';

  if (err instanceof AppError) {
    logger[err.status >= 500 ? 'error' : 'warn'](
      { requestId, code: err.code, status: err.status, cause: err.cause }, err.message);
    return res.status(err.status).json({
      error: { code: err.code, message: err.userMessage, requestId, details: err.details },
    });
  }

  if (err instanceof ZodError) {
    return res.status(400).json({
      error: { code: 'validation_failed', message: 'Some fields are invalid.', requestId,
               details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
    });
  }

  if (isPrismaUniqueViolation(err)) {
    return res.status(409).json({
      error: { code: 'conflict', message: 'That already exists.', requestId } });
  }

  // Nothing internal ever reaches the client body.
  logger.error({ requestId, err }, 'unhandled error');
  return res.status(500).json({
    error: { code: 'internal_error', message: 'Something went wrong on our side.', requestId } });
};
```

### 5.2 Log redaction

```ts
// platform/logging/redact.ts
export const redactPaths = [
  'promptText', '*.promptText', '*.*.promptText',       // NFR-4.3 — the product itself
  'password', 'passwordHash', 'req.body.password',
  'req.headers.authorization', 'req.headers.cookie',
  'refreshToken', 'accessToken', 'idToken', 'code', 'codeHash',
  '*.client_secret', '*.payment_session_id',
  'STRIPE_SECRET_KEY', 'RAZORPAY_KEY_SECRET', 'PAYPAL_CLIENT_SECRET', 'CASHFREE_SECRET_KEY',
];
```

A test asserts that a log line produced while serving `/prompts/:id/full` contains
no substring of the released text.

### 5.3 Transaction helper

```ts
// platform/db/transaction.ts
export function withTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(fn, {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    timeout: 15_000,     // settlement does real work; the default 5s is too tight
    maxWait: 5_000,
  });
}
```

`ReadCommitted` plus the explicit `SELECT … FOR UPDATE` in settlement is the
correct pairing: serialisable isolation would push contention into retry loops on
a path where a row lock is precise and cheap.

### 5.4 Prisma client and Neon pooling

```ts
// platform/db/prisma.ts
export const prisma = new PrismaClient({
  datasources: { db: { url: env.DATABASE_URL } },   // pooled endpoint
  log: isProduction ? ['warn', 'error'] : ['query', 'warn', 'error'],
});
```

`DATABASE_URL` must carry `?pgbouncer=true&connection_limit=10&pool_timeout=20`.
Ten connections per task × the maximum task count must stay under the Neon
compute's connection ceiling; the number is recorded in [DevOps §6.2](./DEVOPS.md#62-database-connections)
and must be revisited whenever autoscaling limits change.

---

## 6. Testing design

| Layer | Tool | What it proves |
|---|---|---|
| Unit | Vitest | State machine legality, money maths, preview truncation, PayPal decimal parsing, receipt numbering |
| Integration | Supertest + Testcontainers Postgres + ioredis-mock | Every endpoint against a real schema, real constraints, real transactions |
| Contract | Vitest + the frontend's own Zod schemas | Responses parse in the client (SRS §7.3) |
| Security | Vitest | 403 for non-owners; **no response in the entire suite contains `promptText` except the one guarded route** |
| Provider | Nock + recorded sandbox fixtures | Adapter translation for all four gateways |
| Load | k6 | NFR-1.1 at 100 req/s on a 10,000-row catalogue |

The security test is written as a sweep rather than a per-endpoint assertion:

```ts
// tests/security/no-prompt-text-leak.test.ts
it('never returns promptText outside the guarded route', async () => {
  for (const call of ALL_ENDPOINT_CALLS) {                 // every route in the app
    const res = await call(agent);
    if (call.route === 'GET /prompts/:id/full') continue;
    expect(JSON.stringify(res.body)).not.toContain(SEEDED_PROMPT_TEXT_FRAGMENT);
  }
});
```

New endpoints are added to `ALL_ENDPOINT_CALLS` by a route-table walk, so a
future endpoint cannot silently escape the check.

---

## 7. Performance notes

| Path | Technique |
|---|---|
| `GET /prompts` | Composite index `(status, publishedAt DESC, id)` serves the default sort with no sort node; GIN index serves search |
| `GET /prompts` count | `count` runs in the same `$transaction` as the page so both see one snapshot |
| `GET /prompts/:id` | Redis cache keyed `prompt:v1:<id>`, TTL 300 s, deleted on catalogue write |
| Gallery pages | `Cache-Control: public, max-age=60` + strong ETag → most repeat traffic ends at a 304 |
| `GET /library` | Single join, `LISTING_SELECT` + `grantedAt`; index `(userId, grantedAt DESC)` |
| `GET /prompts/:id/full` | Two indexed point reads; never cached |
| Settlement | One transaction, ≤ 8 statements, one row lock held for milliseconds |
| Reconciliation | Batched 200, Redis lock per payment, provider calls concurrency-limited to 10 |

Deep offset pagination degrades past roughly page 200. It is acceptable in Phase 1
because the gallery is browsed, not crawled; keyset pagination is the documented
upgrade path and requires no API shape change beyond an optional `cursor`.
