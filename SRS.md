# Software Requirements Specification (SRS)

**System:** Promptly Backend — API services for the AI PROMPTS marketplace
**Document version:** 1.0
**Conforms to:** IEEE 830 (adapted)
**Related documents:** [BRS](./BRS.md) · [HLD](./HLD.md) · [LLD](./LLD.md) · [API](./API.md) · [DevOps](./DEVOPS.md) · [Project Guide](./PROJECT_GUIDE.md) · [Project Startup](./PROJECT_STARTUP.md)

---

## 1. Introduction

### 1.1 Purpose

This document specifies the complete behaviour of the Promptly Backend: what it
must do, how it must respond, and under which conditions it must refuse. It is
the contract between the business requirements in the [BRS](./BRS.md) and the
design in the [HLD](./HLD.md) / [LLD](./LLD.md).

Every requirement here is numbered, testable, and traced to a business rule.

### 1.2 Scope

The system is a stateless HTTP API over PostgreSQL and Redis. It serves a public
prompt catalogue, holds carts, authenticates users, prices and settles orders
through four payment gateways, grants permanent entitlements, and issues
receipts. It has no user interface of its own; its sole Phase 1 client is the
`payments-web` React application.

### 1.3 Definitions

| Term | Meaning |
|---|---|
| **Prompt** | A catalogue item. The saleable good is its `promptText`. |
| **Listing** | The public projection of a prompt: everything except `promptText`, plus a truncated `previewText`. |
| **Entitlement** | A permanent record that a user owns a prompt. The library is the set of a user's entitlements. |
| **Settled** | A payment the provider has confirmed, verified server-side. |
| **Minor units** | The integer smallest denomination of a currency. ₹1,299.00 is `129900` paise. |
| **Handoff** | A gateway taking over the UI — redirect, hosted window, or 3-D Secure. |
| **Guest cart** | A cart bound to an anonymous cookie token rather than a user. |
| **Idempotency key** | A client-minted UUID guaranteeing an operation charges at most once. |

### 1.4 Requirement notation

- **FR-x.y** — functional requirement
- **NFR-x** — non-functional requirement
- **BRL-n** — business rule from [BRS §6](./BRS.md#6-business-rules)
- Keywords **MUST**, **MUST NOT**, **SHOULD**, **MAY** per RFC 2119.

---

## 2. Overall description

### 2.1 Product perspective

```
┌──────────────────────┐         ┌──────────────────────────────┐
│  payments-web (SPA)  │◄───────►│   Promptly Backend (this)    │
│  React 18 · TS       │  HTTPS  │   Node · Express · TS        │
└──────────────────────┘  JSON   └───────┬──────────┬───────────┘
                                         │          │
                          ┌──────────────┘          └─────────────┐
                          ▼                                       ▼
                 ┌─────────────────┐                   ┌────────────────────┐
                 │ Neon PostgreSQL │                   │ Payment providers  │
                 │ Redis           │                   │ Stripe · Razorpay  │
                 │ S3 (receipts)   │                   │ PayPal · Cashfree  │
                 └─────────────────┘                   │ Google OAuth       │
                                                       └────────────────────┘
```

The backend is designed **to the interface the frontend already speaks.** The
frontend's `src/core/http/client.ts` already sends `Authorization: Bearer`,
`X-Request-Id`, and `withCredentials: true`, and already retries once through
`POST /auth/refresh` on a 401. The API is specified to match that behaviour
exactly rather than requiring the client to be rewritten around it.

### 2.2 User classes

| Class | Authenticated | Can do |
|---|---|---|
| **Guest** | No | Browse, search, filter, view listings, add to cart |
| **Buyer** | Yes | Everything a guest can, plus checkout, pay, own a library, read receipts |
| **Support/Admin** | Yes, elevated | Read orders and payments, issue refunds, resend receipts (internal API, Phase 1: read-only + refund) |
| **Provider webhook** | Signature | Report payment state transitions |

### 2.3 Operating environment

Node.js 20 LTS on Linux containers (AWS ECS Fargate), Neon serverless PostgreSQL
16, Redis 7 (ElastiCache), S3. See [DevOps](./DEVOPS.md).

### 2.4 Design constraints inherited from the frontend

These are not negotiable; the client already implements them.

| Constraint | Source |
|---|---|
| Money is `{ amountMinor: int, currency: enum }` | `src/payments/domain/money.ts` |
| Currency enum is exactly `INR, USD, EUR, GBP, AED, SGD` | same |
| Payment status vocabulary is exactly the eight canonical states | `src/payments/domain/payment.ts` |
| Payment method types are exactly `card, upi, netbanking, wallet, paypal_account, bank_transfer` | same |
| Gateway ids are exactly `stripe, razorpay, paypal, cashfree` | `src/payments/domain/gateway-id.ts` |
| `PaymentAction` is `none` \| `redirect{url}` \| `sdk_handoff{payload}` | `src/payments/domain/payment.ts` |
| Gateway endpoints respond with **provider-native** payload shapes; adapters translate | `src/test/msw/handlers.ts` |
| Prompt `category` must be one of the ten frontend `CATEGORIES` values | `src/features/marketplace/api/prompts-data.ts` |
| `aspect` ∈ `3/4, 1/1, 4/3, 2/3, 16/9, 9/16`; `outputType` ∈ `image, video, gif` | `src/features/marketplace/types/index.ts` |
| Access token in memory, refresh token in httpOnly cookie | `src/core/http/client.ts`, `CLAUDE.md` invariant 8 |

**A response that violates any of these fails Zod parsing in the client and
surfaces as an error to the user.** Contract tests enforce them (see §7.3).

---

## 3. Functional requirements

### FR-1 · Catalogue — public gallery

> Traces to BR-1, BRL-11. No authentication anywhere in this section.

| ID | Requirement |
|---|---|
| FR-1.1 | The system MUST expose `GET /prompts` without authentication. An `Authorization` header, if present, MUST NOT change the response body. |
| FR-1.2 | The response MUST be a paginated envelope: `{ items: Listing[], page: { page, pageSize, totalItems, totalPages, hasNext } }`. |
| FR-1.3 | `pageSize` MUST default to 24 and MUST be clamped to the range 1–60. A larger request is clamped, not rejected. |
| FR-1.4 | `page` MUST default to 1 and be 1-indexed. A page beyond the last MUST return `200` with an empty `items` array, never `404`. |
| FR-1.5 | A `Listing` MUST contain exactly: `id, title, category, price, creator, outputType, aspect, model, tokens, previewText`. |
| FR-1.6 | A `Listing` MUST NOT contain `promptText` under any field name, at any nesting depth, in any response from any endpoint other than the guarded release path (FR-6.1). |
| FR-1.7 | `previewText` MUST be derived server-side by truncation of `promptText` and MUST NOT permit reconstruction of the remainder. Truncation MUST occur at a word boundary at or before 140 characters. |
| FR-1.8 | The system MUST support filtering by `category` (exact match against the ten permitted values). `category=All` or omission means no filter. |
| FR-1.9 | The system MUST support filtering by `outputType`, `model`, `creator`, `minPrice` and `maxPrice`. Price filters are expressed in **minor units**. |
| FR-1.10 | Multiple filters MUST combine with AND. |
| FR-1.11 | The system MUST support `query` for full-text search across `title`, `category`, `creator`, `previewText` **and `promptText`**. |
| FR-1.12 | Search over `promptText` MUST return matching listings **without** disclosing the matched text — no snippets, no highlights, no match offsets. |
| FR-1.13 | Search MUST be rank-ordered by relevance, with `title` weighted above `creator`/`category`, above `promptText`. |
| FR-1.14 | The system MUST support `sort` ∈ `relevance` (default when `query` present), `newest` (default otherwise), `price_asc`, `price_desc`. |
| FR-1.15 | Ordering MUST be deterministic; every sort MUST break ties on `id` so pagination cannot repeat or skip a row. |
| FR-1.16 | Only prompts with `status = published` MUST be returned. |
| FR-1.17 | An unknown or malformed query parameter value MUST produce `400` with a field-level error, not a silent default. |
| FR-1.18 | `GET /categories` MUST return the categories with a published-prompt count each. |
| FR-1.19 | Gallery responses MUST carry `Cache-Control: public, max-age=60` and a strong `ETag`; a matching `If-None-Match` MUST yield `304`. |

### FR-2 · Catalogue — item detail

> Traces to BR-2.

| ID | Requirement |
|---|---|
| FR-2.1 | `GET /prompts/:id` MUST return one `Listing` without authentication. |
| FR-2.2 | An unknown or unpublished id MUST return `404` with the standard error body. The two cases MUST be indistinguishable to the caller. |
| FR-2.3 | When the caller is authenticated, the response MUST include `owned: boolean` indicating whether they hold an entitlement. When unauthenticated, `owned` MUST be `false`. |
| FR-2.4 | `owned: true` MUST NOT itself release any prompt text. It is a UI hint; FR-6 is the gate. |
| FR-2.5 | The detail response MAY include related listings (same category, up to 6), each a full `Listing`. |

### FR-3 · Cart

> Traces to BR-3, BRL-13. **A cart is available to guests.**

| ID | Requirement |
|---|---|
| FR-3.1 | `GET /cart` MUST return the caller's cart. It MUST succeed for guests and for authenticated users alike. |
| FR-3.2 | For a guest, the cart MUST be identified by an opaque token in an httpOnly cookie (`pm_cart`), issued on first cart write. |
| FR-3.3 | For an authenticated user, the cart MUST be identified by user id; the cookie MUST be ignored once a user cart exists. |
| FR-3.4 | `POST /cart/items` with `{ promptId }` MUST add the prompt and return the whole cart. |
| FR-3.5 | Adding a prompt already in the cart MUST be a no-op returning `200`, not an error. The cart is a set. |
| FR-3.6 | Adding a prompt the user already owns MUST return `409 already_owned`. |
| FR-3.7 | Adding an unknown or unpublished prompt MUST return `404`. |
| FR-3.8 | A cart line MUST snapshot `unitPriceMinor` at the time of adding, and the cart response MUST also carry the prompt's `currentPriceMinor`. |
| FR-3.9 | When a snapshot price and current price differ, the cart response MUST flag the line as `repriced` and the **current** price MUST be used for all totals. A stale snapshot MUST never be charged. |
| FR-3.10 | `DELETE /cart/items/:promptId` MUST remove the line and return the cart. Removing an absent line MUST return `200`, not `404`. |
| FR-3.11 | `DELETE /cart` MUST empty the cart. |
| FR-3.12 | A cart MUST hold at most 50 lines; exceeding this MUST return `422 cart_limit_exceeded`. |
| FR-3.13 | Cart totals MUST be computed server-side and returned as `subtotal`, `tax`, `total`, each a `Money` object. |
| FR-3.14 | All lines in a cart MUST share one currency. Phase 1: INR. |
| FR-3.15 | A guest cart MUST expire 30 days after its last write. A user cart MUST NOT expire. |
| FR-3.16 | On successful login or signup, a guest cart identified by the request's `pm_cart` cookie MUST be merged into the user's cart: the union of lines, prices re-read from the catalogue, already-owned prompts silently dropped. The guest cart MUST then be deleted and the cookie cleared. |
| FR-3.17 | Merging MUST NOT fail the login. A merge error MUST be logged and the login MUST still succeed. |

### FR-4 · Identity and access

> Traces to BR-4, BRL-12.

#### FR-4.A Registration

| ID | Requirement |
|---|---|
| FR-4.1 | The system MUST offer exactly two account-creation paths: **(a)** Google, **(b)** email **or** phone with a password. No other provider, no magic link, in Phase 1. |
| FR-4.2 | `POST /auth/signup` MUST accept `{ name, password, email? , phone? }` with **at least one** of `email` or `phone` present. |
| FR-4.3 | Passwords MUST be at least 10 characters and MUST be checked against a breached-password list. Composition rules (symbols, digits) MUST NOT be imposed. |
| FR-4.4 | Passwords MUST be hashed with Argon2id (memory ≥ 64 MiB, time ≥ 3, parallelism 1). Plaintext MUST never be logged or persisted. |
| FR-4.5 | Email MUST be normalised (trimmed, lower-cased) and unique. Phone MUST be normalised to E.164 and unique. |
| FR-4.6 | A duplicate email or phone MUST return `409`. The message MUST NOT reveal which identifier already exists beyond what the user submitted. |
| FR-4.7 | Signup MUST return an authenticated session immediately. Verification MUST NOT block the first purchase. |
| FR-4.8 | An email signup MUST trigger a verification email; a phone signup MUST trigger an OTP. Both MUST be recorded as `emailVerifiedAt` / `phoneVerifiedAt` when completed. |
| FR-4.9 | `POST /auth/google` MUST accept a Google ID token, verify its signature, `aud`, `iss` and expiry against Google's JWKS, and create or attach an account by verified email. |
| FR-4.10 | If a Google email matches an existing password account, the Google identity MUST be linked to that same user, not create a second one. |
| FR-4.11 | A Google account MUST be created with `emailVerifiedAt` set from the token's `email_verified` claim, and with no password hash. |
| FR-4.12 | A user with no password (Google-only) MUST be able to set one via the password-reset flow, which then adds a second identity rather than replacing the first. |

#### FR-4.B Session

| ID | Requirement |
|---|---|
| FR-4.13 | `POST /auth/login` MUST accept `{ identifier, password }` where `identifier` is an email or phone. |
| FR-4.14 | Authentication responses MUST be uniform in body and timing for unknown-user and wrong-password cases. |
| FR-4.15 | A successful authentication MUST return `{ accessToken, expiresIn, user }` in the body and set the refresh token as an httpOnly, Secure, SameSite=Lax cookie. |
| FR-4.16 | The access token MUST be a JWT, RS256-signed, TTL 15 minutes, carrying `sub`, `sid`, `iat`, `exp`, `iss`, `aud`. It MUST NOT carry email, name, or any entitlement claim. |
| FR-4.17 | The refresh token MUST be opaque (≥ 256 bits of entropy), stored only as a hash, TTL 30 days. |
| FR-4.18 | `POST /auth/refresh` MUST read the cookie, rotate the refresh token, and return `{ accessToken, expiresIn }`. It MUST accept an empty body — the frontend sends `null`. |
| FR-4.19 | Refresh tokens MUST be rotated on every use. Presenting an already-rotated token MUST revoke the entire token family and return `401`. |
| FR-4.20 | `POST /auth/logout` MUST revoke the current refresh token family and clear the cookie. It MUST return `204` even when no session exists. |
| FR-4.21 | `GET /auth/session` MUST return the current user, or `401` when unauthenticated. |
| FR-4.22 | Every `401` MUST use the exact shape the frontend's `mapHttpError` classifies as `unauthorized`, so its single-retry refresh interceptor engages correctly. |
| FR-4.23 | Login MUST be rate-limited to 10 attempts per identifier per 15 minutes and 30 per IP per 15 minutes, returning `429` with `Retry-After`. |
| FR-4.24 | `POST /auth/otp/request` and `POST /auth/otp/verify` MUST support phone verification: 6 digits, 10-minute TTL, max 5 verification attempts, max 3 sends per hour per phone. OTPs MUST be stored hashed. |
| FR-4.25 | Password reset MUST use a single-use token with a 30-minute TTL, and MUST revoke all refresh token families on success. |

#### FR-4.C Authorisation

| ID | Requirement |
|---|---|
| FR-4.26 | Public endpoints (FR-1, FR-2) MUST NOT require authentication. |
| FR-4.27 | Cart endpoints (FR-3) MUST work for guests. |
| FR-4.28 | Checkout, orders, payments, library, receipts MUST require a valid access token and MUST return `401` otherwise. |
| FR-4.29 | Every user-scoped resource MUST be filtered by `userId` in the query itself. Fetch-then-compare authorisation is prohibited. |
| FR-4.30 | A user requesting another user's order, payment, receipt or library entry MUST receive `404`, not `403` — resource existence MUST NOT leak. |

### FR-5 · Checkout, orders and payments

> Traces to BR-5, BR-6, BR-7, BRL-2, BRL-4, BRL-9, BRL-15.

#### FR-5.A Checkout session

| ID | Requirement |
|---|---|
| FR-5.1 | `POST /checkout/session` MUST require authentication. An unauthenticated call MUST return `401` — this is the login wall. |
| FR-5.2 | The system MUST build the order from the **server-side cart**, ignoring any client-supplied lines, prompt ids, quantities or amounts. |
| FR-5.3 | The system MUST re-read every price from the catalogue at session creation and snapshot it onto the order lines. |
| FR-5.4 | An empty cart MUST return `422 cart_empty`. |
| FR-5.5 | Prompts already owned MUST be dropped from the order, and the response MUST report them in `droppedLines`. If the order is then empty, `422 already_owned`. |
| FR-5.6 | The response MUST contain `{ orderId, orderNumber, lines, subtotal, tax, total, currency, availableMethods, expiresAt }`. |
| FR-5.7 | `availableMethods` MUST list only methods routable for the order currency, so the client's picker matches what the server will actually accept. |
| FR-5.8 | A checkout session MUST expire after 30 minutes. A payment attempt against an expired order MUST return `410 order_expired`. |
| FR-5.9 | Calling `POST /checkout/session` again with an unchanged cart and a live session MUST return the **same** order, not create a second one. |
| FR-5.10 | An order MUST be immutable once any payment against it reaches `processing` or beyond. |

#### FR-5.B Payment initiation

| ID | Requirement |
|---|---|
| FR-5.11 | The system MUST expose the four gateway endpoint groups the frontend adapters call, at the paths and with the provider-native response shapes documented in [API §6](./API.md#6-payments). |
| FR-5.12 | Every payment-creating endpoint MUST accept the frontend's canonical `PaymentRequest` body. |
| FR-5.13 | The system MUST resolve `request.orderId` to an order **owned by the authenticated caller**. An unknown or foreign order MUST return `404`. |
| FR-5.14 | The system MUST charge the **order's** server-computed total. `request.amount` MUST be treated as advisory only and MUST NOT determine the charge. |
| FR-5.15 | If `request.amount` differs from the order total, the system MUST log the discrepancy at warning level with the order id and both values, and MUST proceed with the order total. |
| FR-5.16 | `request.customer` MUST be ignored for identity; the payer is the authenticated user. Contact details MAY be used for the provider's receipt fields. |
| FR-5.17 | Every payment-creating endpoint MUST require an `Idempotency-Key` header. A missing key MUST return `400`. |
| FR-5.18 | A repeat of a completed request with the same key and an identical request body MUST replay the stored response with the original status code and MUST NOT contact the provider. |
| FR-5.19 | The same key with a **different** body MUST return `409 idempotency_key_reuse`. |
| FR-5.20 | A key whose original request is still in flight MUST return `409 request_in_progress`. |
| FR-5.21 | Idempotency records MUST persist for at least 24 hours. |
| FR-5.22 | Provider secret keys MUST be used only server-side; no secret MUST appear in any response. |
| FR-5.23 | An order MUST NOT have two payments in a non-terminal state simultaneously. A second attempt while one is live MUST return `409 payment_in_progress`. |
| FR-5.24 | After a payment fails or is cancelled, a new attempt on the same order MUST be permitted with a new idempotency key. |

#### FR-5.C Payment status and settlement

| ID | Requirement |
|---|---|
| FR-5.25 | Each gateway group MUST expose a status endpoint returning the provider-native payload, used by the client's polling loop. |
| FR-5.26 | Status endpoints MUST reflect the system's own record, refreshed from the provider when the record is non-terminal and older than 5 seconds. |
| FR-5.27 | Status endpoints MUST NOT themselves cause settlement side effects beyond recording an observed provider state. |
| FR-5.28 | A payment MUST reach `succeeded` only via verified provider confirmation: a signature-verified webhook, or a server-to-server fetch authenticated with the secret key. |
| FR-5.29 | The system MUST enforce the canonical lifecycle. An illegal transition MUST be rejected and recorded, never applied. Legal transitions are tabulated in [LLD §4.5](./LLD.md#45-payment-state-machine). |
| FR-5.30 | Transitions MUST be idempotent. Re-delivery of a webhook already applied MUST be a recorded no-op. |
| FR-5.31 | Every transition MUST append an immutable `PaymentEvent` recording from-state, to-state, source (`api`/`webhook`/`poll`/`reconciliation`) and the raw provider payload. |
| FR-5.32 | `POST /webhooks/:gateway` MUST verify the provider signature over the **raw, unparsed** request body and MUST reject an invalid signature with `400` without processing. |
| FR-5.33 | Webhooks MUST be deduplicated by provider event id; a repeat MUST return `200` without reprocessing. |
| FR-5.34 | Webhook endpoints MUST be unauthenticated (signature is the credential) and MUST be excluded from the JSON body parser. |
| FR-5.35 | Webhooks MUST be acknowledged with `2xx` within 5 seconds; slow work MUST be queued. |
| FR-5.36 | A webhook whose amount or currency disagrees with the payment record MUST NOT settle it. It MUST be recorded, alerted, and left for manual reconciliation. |
| FR-5.37 | A reconciliation job MUST run every 15 minutes over non-terminal payments older than 10 minutes, fetch authoritative provider state, and apply legal transitions. |
| FR-5.38 | A payment non-terminal for more than 24 hours MUST be marked `failed` with code `expired_unsettled` and MUST raise an operational alert. |

#### FR-5.D History

| ID | Requirement |
|---|---|
| FR-5.39 | `GET /orders` MUST return the caller's orders, newest first, paginated, each with lines, totals, status and payment summary. |
| FR-5.40 | `GET /orders/:id` MUST return one order owned by the caller, including its full payment attempt history. |
| FR-5.41 | `GET /payments/history` MUST return the caller's payment attempts — **including failed and cancelled ones** — with gateway, method, amount, status, timestamps and failure reason. |
| FR-5.42 | Payment history MUST NOT expose provider secrets, raw webhook payloads, or internal reconciliation notes. |

### FR-6 · Entitlements and library

> Traces to BR-9, BR-10, BRL-1, BRL-5, BRL-6. **This is the paywall.**

| ID | Requirement |
|---|---|
| FR-6.1 | `GET /prompts/:id/full` MUST be the **only** route in the entire system that returns `promptText`. |
| FR-6.2 | It MUST require authentication; unauthenticated MUST return `401`. |
| FR-6.3 | It MUST verify, on **every** call, that an entitlement row exists for `(userId, promptId)`. No cache, no session claim, no token claim substitutes for this read. |
| FR-6.4 | Without an entitlement it MUST return `403 not_entitled` and MUST NOT include any part of the prompt text, not even in an error message or log line. |
| FR-6.5 | The response MUST be exactly `{ id, promptText }`, matching the frontend's `UnlockedPromptSchema`. |
| FR-6.6 | Responses MUST carry `Cache-Control: private, no-store` and MUST NOT be cached by any CDN or shared cache. |
| FR-6.7 | Entitlements MUST be granted **only** inside the same database transaction that moves a payment to `succeeded`. |
| FR-6.8 | Entitlement grant MUST be idempotent: `UNIQUE (userId, promptId)` with an upsert. A replayed webhook MUST NOT create duplicates or a second receipt. |
| FR-6.9 | Entitlements MUST NOT expire and MUST NOT be revoked by inactivity, logout, or password reset. |
| FR-6.10 | Phase 1 MUST NOT revoke an entitlement on refund. Refunds are recorded; the ownership decision is deferred to policy (BRL-6). |
| FR-6.11 | `GET /library` MUST return the caller's owned prompts, paginated, newest acquisition first, each with the listing fields plus `acquiredAt`, `orderId` and `receiptNumber`. |
| FR-6.12 | `GET /library` MUST NOT include `promptText`. The library lists what is owned; FR-6.1 releases it. |
| FR-6.13 | Entitlement checks MUST be logged with user id, prompt id and outcome, for security monitoring and leak detection. |
| FR-6.14 | Requests to `/prompts/:id/full` MUST be rate-limited to 60 per user per minute to blunt bulk extraction by a compromised account. |

### FR-7 · Receipts

> Traces to BR-8, BRL-7, BRL-8.

| ID | Requirement |
|---|---|
| FR-7.1 | Exactly one receipt MUST be issued per settled payment — never one per prompt. |
| FR-7.2 | The receipt MUST be created in the same transaction as settlement and entitlement grant (FR-6.7). |
| FR-7.3 | Receipt numbers MUST follow `AIP-<YYYY>-<NNNN>`, sequential within the calendar year, globally unique, gap-tolerant, never reused. |
| FR-7.4 | Numbers MUST be allocated by a database sequence, not by counting existing rows. |
| FR-7.5 | Every monetary figure on a receipt MUST derive from the **settled payment**, not from the checkout form or client state. |
| FR-7.6 | A receipt MUST record: number, issued-at instant, payment id, gateway reference, gateway, method, buyer name and email, line items with prices, and total. |
| FR-7.7 | Receipt content MUST be immutable after issue. A correction MUST be a new credit document, never an edit. |
| FR-7.8 | `GET /receipts` MUST list the caller's receipts, newest first, paginated. |
| FR-7.9 | `GET /receipts/:number` MUST return one receipt owned by the caller, or `404`. |
| FR-7.10 | `GET /receipts/:number/pdf` MUST return the PDF, either inline or as a redirect to a signed URL expiring within 5 minutes. |
| FR-7.11 | The PDF MUST be generated server-side and archived to object storage, so the document is reproducible years later independently of any client. |
| FR-7.12 | The PDF and the JSON MUST be generated from the same record, so the page on screen is the file on disk. |
| FR-7.13 | Receipts MUST be retained for 7 years and MUST survive account deletion (legal-basis override on erasure). |

### FR-8 · Cross-cutting API behaviour

| ID | Requirement |
|---|---|
| FR-8.1 | All endpoints MUST be under `/api/v1`. The version MUST change only on a breaking change. |
| FR-8.2 | Every error MUST use one body shape: `{ error: { code, message, requestId, details? } }`. |
| FR-8.3 | `code` MUST map onto the frontend's `ErrorKind` taxonomy so `mapHttpError` classifies it without special cases. |
| FR-8.4 | `message` MUST be safe to display to an end user. Internal detail MUST go to logs, never to the body. |
| FR-8.5 | Every request MUST have a request id: the client's `X-Request-Id` when present, else generated. It MUST appear in the response header, in the error body, and on every log line for that request. |
| FR-8.6 | Every request body MUST be validated with Zod at the boundary before reaching a service. Validation failure MUST return `400` with field paths. |
| FR-8.7 | Unknown fields in request bodies MUST be stripped, not rejected. |
| FR-8.8 | CORS MUST allow only configured origins, with `credentials: true`, and MUST expose `X-Request-Id`. |
| FR-8.9 | Responses MUST be gzip/brotli compressed above 1 KB. |
| FR-8.10 | `GET /health` (liveness) and `GET /health/ready` (DB + Redis reachable) MUST exist and MUST NOT require authentication. |
| FR-8.11 | Request bodies MUST be limited to 100 KB, except webhook endpoints at 1 MB. |
| FR-8.12 | `GET` and `HEAD` MUST be side-effect free. |

---

## 4. Non-functional requirements

### 4.1 Performance

| ID | Requirement |
|---|---|
| NFR-1.1 | `GET /prompts` p95 < 300 ms, p99 < 600 ms, at 100 req/s with a 10,000-row catalogue. |
| NFR-1.2 | `GET /prompts/:id` p95 < 150 ms. |
| NFR-1.3 | `GET /prompts/:id/full` p95 < 200 ms — the entitlement read is a single indexed lookup. |
| NFR-1.4 | Payment creation p95 < 1,500 ms including the provider round trip. |
| NFR-1.5 | Webhook acknowledgement p95 < 500 ms. |
| NFR-1.6 | Search MUST use a GIN index; sequential scans on the prompt table are prohibited in production plans. |
| NFR-1.7 | No endpoint may issue an unbounded query. Every list is paginated with a hard ceiling. |
| NFR-1.8 | N+1 queries are prohibited; list endpoints MUST fetch relations in a bounded number of statements. |

### 4.2 Scalability

| ID | Requirement |
|---|---|
| NFR-2.1 | Application containers MUST be stateless; all state lives in Postgres, Redis or S3. |
| NFR-2.2 | The system MUST scale horizontally with no sticky sessions. |
| NFR-2.3 | Database access MUST use Neon's pooled endpoint; per-container Prisma pool size MUST be bounded and configured. |
| NFR-2.4 | Redis MUST NOT be required for correctness of payments — only for rate limiting, caching and locks. A Redis outage MUST degrade throughput, never money. |

### 4.3 Availability and reliability

| ID | Requirement |
|---|---|
| NFR-3.1 | 99.9% monthly availability for catalogue and checkout. |
| NFR-3.2 | Graceful shutdown: stop accepting, drain in-flight up to 30 s, then exit. |
| NFR-3.3 | Every external call MUST have a timeout (provider 15 s, Google 5 s) and MUST NOT retry non-idempotent operations. |
| NFR-3.4 | Provider clients MUST use a circuit breaker; an open breaker MUST surface as `gateway_unavailable`, which the frontend already treats as retryable. |
| NFR-3.5 | A payment MUST never be lost by a crash: the local record is written before the provider is called, and reconciliation recovers anything in between. |
| NFR-3.6 | RPO ≤ 5 minutes, RTO ≤ 1 hour (see [DevOps §9](./DEVOPS.md#9-backup-and-disaster-recovery)). |

### 4.4 Security

| ID | Requirement |
|---|---|
| NFR-4.1 | TLS 1.2+ everywhere; HTTP MUST redirect to HTTPS; HSTS enabled. |
| NFR-4.2 | Secrets MUST come from AWS Secrets Manager. No secret in an image, a repo, or an environment file in version control. |
| NFR-4.3 | Prompt text MUST NOT appear in application logs, error bodies, APM traces, or analytics events — enforced by a log redaction filter. |
| NFR-4.4 | Passwords, tokens, OTPs and provider secrets MUST be redacted from logs. |
| NFR-4.5 | Security headers via Helmet: `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, HSTS. |
| NFR-4.6 | Global rate limit 300 req/min/IP; per-route limits per [API §11](./API.md#11-rate-limits). |
| NFR-4.7 | All database access MUST go through Prisma's parameterised queries; raw SQL MUST use bound parameters. |
| NFR-4.8 | Dependencies MUST be scanned on every build; a critical CVE MUST fail the pipeline. |
| NFR-4.9 | Admin endpoints MUST require a distinct role claim and MUST be audit-logged. |
| NFR-4.10 | The system MUST NOT store card, UPI or bank credentials in any form. |

### 4.5 Maintainability

| ID | Requirement |
|---|---|
| NFR-5.1 | TypeScript `strict`, no `any` in application code. |
| NFR-5.2 | Layer boundaries (route → controller → service → repository) MUST be enforced by lint rules, mirroring the frontend's approach. |
| NFR-5.3 | Line coverage ≥ 80% overall, ≥ 95% on payments, entitlements and auth. |
| NFR-5.4 | Every migration MUST be reversible or MUST document why it is not. |
| NFR-5.5 | The OpenAPI document MUST be generated from the Zod schemas that actually validate requests, so it cannot drift. |
| NFR-5.6 | A documented change to the API contract MUST update [API.md](./API.md) in the same pull request. |

### 4.6 Observability

| ID | Requirement |
|---|---|
| NFR-6.1 | Logs MUST be structured JSON with request id, user id (when known), route, status and duration. |
| NFR-6.2 | Payment state transitions MUST emit a metric tagged by gateway, method and outcome. |
| NFR-6.3 | Alerts MUST fire on: payment success rate drop, webhook signature failures, entitlement-check denials spiking, reconciliation backlog, DB pool saturation. |
| NFR-6.4 | Traces MUST span the full request including provider calls. |

---

## 5. External interfaces

| Interface | Direction | Protocol | Notes |
|---|---|---|---|
| `payments-web` | inbound | HTTPS/JSON | Contract in [API.md](./API.md) |
| Stripe | outbound + webhook | HTTPS | PaymentIntents; `Stripe-Signature` |
| Razorpay | outbound + webhook | HTTPS | Orders + signature verify; `X-Razorpay-Signature` |
| PayPal | outbound + webhook | HTTPS | Orders v2, create/capture; webhook id verification |
| Cashfree | outbound + webhook | HTTPS | Orders; `x-webhook-signature` |
| Google Identity | outbound | HTTPS | ID token verification via JWKS |
| Email provider | outbound | HTTPS | Verification, receipts |
| SMS provider | outbound | HTTPS | OTP |
| Neon PostgreSQL | outbound | TLS/Postgres | Pooled endpoint |
| Redis | outbound | TLS/RESP | Cache, limits, locks |
| S3 | outbound | HTTPS | Receipt PDFs |

---

## 6. Data requirements

Full schema in [LLD §3](./LLD.md#3-data-model). Summary of retention:

| Data | Retention | Basis |
|---|---|---|
| Orders, payments, payment events, receipts | 7 years | Financial/tax |
| Entitlements | Indefinite | The purchase is permanent (BRL-6) |
| Guest carts | 30 days after last write | Housekeeping |
| Idempotency records | 24 hours minimum | FR-5.21 |
| Webhook events | 90 days | Debugging, dispute |
| Refresh tokens | Until expiry or revocation | Session |
| OTP challenges | 10 minutes | FR-4.24 |
| Application logs | 30 days hot, 1 year archived | Operations |

---

## 7. Acceptance criteria

### 7.1 Definition of done — per requirement

A requirement is done when it has an automated test that fails without the
implementation, the OpenAPI document reflects it, and [API.md](./API.md) documents
it.

### 7.2 Critical acceptance scenarios

| # | Scenario | Expected |
|---|---|---|
| AC-1 | Guest lists gallery, filters by `Nature`, searches `fog`, pages to 2 | `200`, correct envelope, no `promptText` anywhere |
| AC-2 | Guest adds two prompts, signs up with Google, opens cart | Both lines present, prices server-computed |
| AC-3 | Guest attempts `POST /checkout/session` | `401` |
| AC-4 | Buyer checks out, client sends `amount: 100` for a ₹1,299 order | Charged ₹1,299; discrepancy logged |
| AC-5 | Buyer double-taps pay with one idempotency key | One provider call, one payment, replayed response |
| AC-6 | Provider webhook arrives twice for one payment | One settlement, one entitlement, one receipt |
| AC-7 | Buyer requests `/prompts/:id/full` for an owned prompt | `200 { id, promptText }` |
| AC-8 | Buyer requests `/prompts/:id/full` for a prompt they do not own | `403 not_entitled`, no text in body or logs |
| AC-9 | Buyer logs out, clears the browser, logs in on another device | Library intact, receipts intact |
| AC-10 | Buyer buys four prompts in one payment | Four entitlements, **one** receipt, one sequential number |
| AC-11 | Payment redirects to 3-D Secure and returns | Same payment resumed, no second charge |
| AC-12 | Webhook arrives with a mismatched amount | Not settled; alert raised |
| AC-13 | Forged webhook signature | `400`, nothing processed |
| AC-14 | Refresh token replayed after rotation | `401`, whole family revoked |
| AC-15 | User A requests user B's receipt | `404` |
| AC-16 | Price changes after a prompt is in a cart | Current price charged, receipt matches charge |

### 7.3 Contract tests against the live frontend schemas

The frontend's Zod schemas are the acceptance oracle. CI MUST assert that real
API responses parse cleanly against:

| Frontend schema | Endpoint |
|---|---|
| `PromptSchema` / `PromptListSchema` | `GET /prompts`, `GET /prompts/:id` |
| `UnlockedPromptSchema` | `GET /prompts/:id/full` |
| Stripe / Razorpay / PayPal / Cashfree adapter schemas | each gateway group |
| `PaymentSchema` after adapter translation | the whole payment path |

A response that a frontend schema rejects is a failed build, not a frontend bug.

---

## 8. Traceability matrix

| Business rule | Functional requirements |
|---|---|
| BRL-1 entitlement gate | FR-6.1 – FR-6.6, FR-6.13, FR-6.14 |
| BRL-2 server pricing | FR-5.2, FR-5.3, FR-5.14, FR-5.15 |
| BRL-3 integer money | FR-3.13, FR-5.6, §2.4 |
| BRL-4 provider-verified settlement | FR-5.28, FR-5.32, FR-5.36 |
| BRL-5 atomic grant | FR-6.7, FR-7.2 |
| BRL-6 permanent ownership | FR-6.9, FR-6.10 |
| BRL-7 one receipt per payment | FR-7.1 |
| BRL-8 sequential numbers | FR-7.3, FR-7.4 |
| BRL-9 idempotency | FR-5.17 – FR-5.21 |
| BRL-10 no credentials stored | NFR-4.10, FR-5.22 |
| BRL-11 open browsing | FR-1.1, FR-3.1, FR-4.26, FR-4.27 |
| BRL-12 two auth methods | FR-4.1 |
| BRL-13 cart survives signup | FR-3.16, FR-3.17 |
| BRL-14 append-only history | FR-5.31, FR-7.7 |
| BRL-15 price snapshot | FR-3.8, FR-5.3, FR-7.5 |
