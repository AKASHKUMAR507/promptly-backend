# API Reference

**Service:** Promptly Backend
**Base URL:** `https://api.promptly.app/api/v1`
**Version:** v1
**Related documents:** [BRS](./BRS.md) · [SRS](./SRS.md) · [HLD](./HLD.md) · [LLD](./LLD.md) · [DevOps](./DEVOPS.md) · [Project Guide](./PROJECT_GUIDE.md) · [Project Startup](./PROJECT_STARTUP.md)

> Set the frontend's `VITE_API_BASE_URL` to the base URL above. Every path in this
> document is relative to it, which is why the frontend's existing calls
> (`/prompts`, `/payments/stripe/intents`, `/auth/refresh`) need no path changes.

---

## 1. Conventions

### 1.1 Authentication

| Header | Value | Used by |
|---|---|---|
| `Authorization` | `Bearer <accessToken>` | All authenticated endpoints |
| `Cookie: pm_refresh` | opaque, httpOnly | `POST /auth/refresh`, `POST /auth/logout` only |
| `Cookie: pm_cart` | opaque, httpOnly | Guest cart endpoints |
| `Idempotency-Key` | UUID v4 | All payment-creating endpoints (**required**) |
| `X-Request-Id` | UUID v4 | Optional; echoed back and used in logs |

Access tokens are JWT RS256, TTL 15 minutes, held in memory by the client.
Refresh tokens are opaque, TTL 30 days, rotated on every use.

Three access levels appear in the tables below:

| Marker | Meaning |
|---|---|
| 🌐 **Public** | No authentication. An `Authorization` header does not change the body. |
| 👤 **Optional** | Works for guests; a valid token enriches the response |
| 🔒 **Required** | `401` without a valid access token |

### 1.2 Money

Every monetary value is an object, never a number:

```json
{ "amountMinor": 129900, "currency": "INR" }
```

`amountMinor` is an integer in the currency's minor unit — `129900` is ₹1,299.00.
Currency is one of `INR USD EUR GBP AED SGD`. Phase 1 catalogue is INR only.

### 1.3 Pagination

Request: `?page=1&pageSize=24`. Response:

```json
{
  "items": [],
  "page": { "page": 1, "pageSize": 24, "totalItems": 137, "totalPages": 6, "hasNext": true }
}
```

`page` is 1-indexed. `pageSize` defaults to 24 and is clamped to 1–60. A page past
the end returns `200` with `items: []`.

### 1.4 Errors

One shape, everywhere:

```json
{
  "error": {
    "code": "not_entitled",
    "message": "You do not own this prompt.",
    "requestId": "0f9c2a8e-...",
    "details": [{ "path": "email", "message": "Invalid email" }]
  }
}
```

`message` is always safe to display. `details` appears only for validation errors.

| Status | Codes | Frontend `ErrorKind` |
|---|---|---|
| 400 | `validation_failed`, `idempotency_key_required`, `invalid_signature` | `validation` |
| 401 | `unauthenticated`, `invalid_credentials`, `invalid_refresh_token`, `refresh_token_expired` | `unauthorized` |
| 402 | `payment_declined` | `gateway_declined` |
| 403 | `not_entitled`, `forbidden` | `forbidden` |
| 404 | `not_found`, `prompt_not_found`, `order_not_found` | `not_found` |
| 409 | `email_taken`, `phone_taken`, `already_owned`, `idempotency_key_reuse`, `request_in_progress`, `payment_in_progress`, `order_already_paid` | `validation` |
| 422 | `prompt_is_free`, `nothing_to_pay_for`, `cart_limit_exceeded`, `mixed_currency_cart` | `validation` |
| 410 | `order_expired` | `validation` |
| 422 | `cart_empty`, `cart_limit_exceeded`, `method_not_supported`, `mixed_currency_cart` | `validation` |
| 429 | `rate_limited` | `rate_limited` |
| 500 | `internal_error` | `server` |
| 503 | `gateway_unavailable`, `service_unavailable` | `gateway_unavailable` |

---

## 2. Endpoint index

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/health` | 🌐 | Liveness |
| GET | `/health/ready` | 🌐 | Readiness (DB + Redis) |
| GET | `/prompts` | 👤 | **Gallery** — paginate, filter, search |
| GET | `/prompts/:id` | 👤 | **Detail** |
| GET | `/prompts/:id/full` | 👤 | **Unlock** — free prompts to anyone, paid prompts to their buyer |
| GET | `/categories` | 🌐 | Categories with counts |
| GET | `/creators` | 🌐 | Creators with counts |
| GET | `/cart` | 👤 | Read cart |
| POST | `/cart/items` | 👤 | **Add to cart** |
| DELETE | `/cart/items/:promptId` | 👤 | Remove line |
| DELETE | `/cart` | 👤 | Empty cart |
| POST | `/auth/signup` | 🌐 | Email/phone + password |
| POST | `/auth/login` | 🌐 | Email/phone + password |
| POST | `/auth/google` | 🌐 | Google ID token |
| POST | `/auth/refresh` | 🌐 (cookie) | Rotate tokens |
| POST | `/auth/logout` | 🔒 | Revoke session |
| GET | `/auth/session` | 🔒 | Current user |
| POST | `/auth/otp/request` | 🌐 | Send phone OTP |
| POST | `/auth/otp/verify` | 🌐 | Verify phone OTP |
| POST | `/auth/password/forgot` | 🌐 | Request reset |
| POST | `/auth/password/reset` | 🌐 | Complete reset |
| POST | `/checkout/session` | 🔒 | **The login wall** — create order |
| GET | `/orders` | 🔒 | Order history |
| GET | `/orders/:id` | 🔒 | Order detail |
| POST | `/payments/stripe/intents` | 🔒 | Create Stripe payment |
| GET | `/payments/stripe/intents/:id` | 🔒 | Stripe status |
| POST | `/payments/stripe/intents/:id/confirm` | 🔒 | Confirm Stripe |
| POST | `/payments/razorpay/orders` | 🔒 | Create Razorpay order |
| GET | `/payments/razorpay/orders/:id` | 🔒 | Razorpay status |
| POST | `/payments/razorpay/orders/:id/verify` | 🔒 | Verify Razorpay signature |
| POST | `/payments/paypal/orders` | 🔒 | Create PayPal order |
| GET | `/payments/paypal/orders/:id` | 🔒 | PayPal status |
| POST | `/payments/paypal/orders/:id/capture` | 🔒 | Capture PayPal |
| POST | `/payments/cashfree/orders` | 🔒 | Create Cashfree order |
| GET | `/payments/cashfree/orders/:id` | 🔒 | Cashfree status |
| POST | `/payments/cashfree/orders/:id/verify` | 🔒 | Verify Cashfree |
| GET | `/payments/history` | 🔒 | **Payment history** |
| POST | `/webhooks/:gateway` | signature | Provider callbacks |
| GET | `/library` | 🔒 | **Purchased prompts, permanently** |
| GET | `/receipts` | 🔒 | Receipt list |
| GET | `/receipts/:number` | 🔒 | Receipt detail |
| GET | `/receipts/:number/pdf` | 🔒 | Receipt PDF |

---

## 3. Catalogue

### 3.1 `GET /prompts` — gallery 👤

Public, paginated, filterable, searchable. Requirement FR-1.

**Query parameters**

| Name | Type | Default | Notes |
|---|---|---|---|
| `page` | int ≥ 1 | `1` | |
| `pageSize` | int | `24` | Clamped to 1–60 |
| `category` | string | — | One of the ten categories, or `All` |
| `query` | string | — | Full-text over title, model, preview **and prompt text**; no snippet is ever returned |
| `outputType` | `image`\|`video`\|`gif` | — | |
| `model` | string | — | e.g. `Midjourney v6` |
| `creator` | string | — | |
| `minPrice` / `maxPrice` | int (minor units) | — | `minPrice=40000` is ₹400.00 |
| `sort` | `relevance`\|`newest`\|`price_asc`\|`price_desc` | `relevance` with `query`, else `newest` | |

**Request**

```http
GET /api/v1/prompts?page=1&pageSize=2&category=Nature&query=fog&sort=relevance
```

**200**

```json
{
  "items": [
    {
      "id": "0f4a1c2e-3b6d-4a91-9f2b-77c0d1e5a884",
      "title": "Moss-covered forest ravine at dawn",
      "category": "Nature",
      "access": "free",
      "price": { "amountMinor": 0, "currency": "INR" },
      "creator": "Iris Kwan",
      "outputType": "image",
      "aspect": "3/4",
      "model": "Midjourney v6",
      "tokens": 212,
      "previewText": "A narrow ravine deep in an old-growth forest, moss climbing every surface, thin shafts of dawn light cutting through fog, a shallow creek…"
    },
    {
      "id": "b1d9f0aa-58c4-4f70-9b1a-2c31d5e77f10",
      "title": "Owl perched in blue hour fog",
      "category": "Animal",
      "access": "paid",
      "price": { "amountMinor": 64900, "currency": "INR" },
      "creator": "Petra Voss",
      "outputType": "image",
      "aspect": "2/3",
      "model": "Midjourney v6",
      "tokens": 200,
      "previewText": "A barn owl perched on a mossy branch during blue hour, thin fog drifting through the forest, cool desaturated palette…"
    }
  ],
  "page": { "page": 1, "pageSize": 2, "totalItems": 2, "totalPages": 1, "hasNext": false }
}
```

> **`access` is the one key that decides whether a prompt is sold.** `"free"`
> means the text is released to anybody who asks and the price is exactly
> `0`; `"paid"` means the text is released only to a holder of an
> entitlement and the price is greater than zero. The two halves cannot
> disagree — a database CHECK constraint (`prompts_access_price`) rejects a
> free row with a price and a paid row without one. **The launch catalogue is
> entirely free.**

**Response headers:** `Cache-Control: public, max-age=60`, `ETag`, `X-Request-Id`.
A matching `If-None-Match` yields `304` with no body.

> **`promptText` never appears in this response.** The second result matched on
> the word "fog" occurring in the *full* prompt text, and the response still shows
> only the truncated preview — search sees everything, the wire carries the
> shop window (FR-1.11, FR-1.12).

**Errors:** `400 validation_failed` for an unknown `category`, `sort`, or a
non-integer price bound.

### 3.2 `GET /prompts/:id` — detail 👤

**200**

```json
{
  "id": "0f4a1c2e-3b6d-4a91-9f2b-77c0d1e5a884",
  "title": "Moss-covered forest ravine at dawn",
  "category": "Nature",
  "price": { "amountMinor": 54900, "currency": "INR" },
  "creator": "Iris Kwan",
  "outputType": "image",
  "aspect": "3/4",
  "model": "Midjourney v6",
  "tokens": 212,
  "previewText": "A narrow ravine deep in an old-growth forest…",
  "owned": false,
  "related": []
}
```

`owned` is `false` for guests and reflects a real entitlement read for
authenticated callers. It is a UI hint only — it releases nothing.

**Errors:** `404 prompt_not_found` for unknown **or unpublished** ids; the two are
deliberately indistinguishable.

### 3.3 `GET /prompts/:id/full` — unlock 🔒

**The only endpoint in the system that returns `promptText`.**

The route admits an anonymous caller; the service decides. It reads the
prompt's `access` from a query that does not mention `promptText`, and only
then loads the column:

- `access = "free"` — released to anyone, signed in or not. No token needed.
- `access = "paid"` — the entitlement row is re-read on every call (FR-6.3);
  no token is `401`, a token without an entitlement is `403`.

```http
GET /api/v1/prompts/0f4a1c2e-.../full
Authorization: Bearer <accessToken>   # omit entirely for a free prompt
```

**200** — `Cache-Control: private, no-store`

```json
{
  "id": "0f4a1c2e-3b6d-4a91-9f2b-77c0d1e5a884",
  "promptText": "A narrow ravine deep in an old-growth forest, moss climbing every surface, thin shafts of dawn light cutting through fog, a shallow creek reflecting green light, shot on 35mm, hyper-detailed texture, cool color grade."
}
```

**403** — a paid prompt, no entitlement. The body contains no fragment of the text.

```json
{ "error": { "code": "not_entitled", "message": "You do not own this prompt.", "requestId": "…" } }
```

**401** — a paid prompt, no credentials at all (`unauthenticated`). A free
prompt never reaches either branch.

**Other errors:** `404 prompt_not_found`, `429 rate_limited` (60 requests
per minute, per user, falling back to per IP for an anonymous caller).

### 3.4 `GET /categories` 🌐

```json
{
  "items": [
    { "name": "Nature", "slug": "nature", "count": 3 },
    { "name": "Professional", "slug": "professional", "count": 2 }
  ]
}
```

Names are exactly the ten values the frontend's `CATEGORIES` constant enumerates.
A category outside that set fails the client's Zod parse, so the seed and any
future admin tooling must not introduce one.

---

## 4. Cart

Works for guests. The first write issues an httpOnly `pm_cart` cookie; the lines
follow the user into their account on login (FR-3.16).

### 4.1 `GET /cart` 👤

```json
{
  "id": "c1a2…",
  "lines": [
    {
      "promptId": "0f4a1c2e-…",
      "title": "Moss-covered forest ravine at dawn",
      "price": { "amountMinor": 54900, "currency": "INR" },
      "currentPrice": { "amountMinor": 54900, "currency": "INR" },
      "aspect": "3/4",
      "posterUrl": null,
      "repriced": false,
      "addedAt": "2026-08-15T09:14:22.104Z"
    }
  ],
  "subtotal": { "amountMinor": 54900, "currency": "INR" },
  "tax":      { "amountMinor": 0,     "currency": "INR" },
  "total":    { "amountMinor": 54900, "currency": "INR" },
  "currency": "INR",
  "itemCount": 1
}
```

`repriced: true` means the catalogue price moved since the line was added. Totals
always use `currentPrice` — a stale snapshot is never charged (FR-3.9).

### 4.2 `POST /cart/items` 👤

```json
{ "promptId": "0f4a1c2e-3b6d-4a91-9f2b-77c0d1e5a884" }
```

**200** — the whole cart, as above. Adding a duplicate is a no-op returning `200`;
the cart is a set.

**Errors:** `404 prompt_not_found`, `409 already_owned`,
`422 cart_limit_exceeded` (50 lines), `422 prompt_is_free` — a free prompt
is not for sale, so it is refused at the door rather than becoming a
zero-value order line.

### 4.3 `DELETE /cart/items/:promptId` 👤 · `DELETE /cart` 👤

Both return the resulting cart with `200`. Removing a line that is not there is
not an error.

---

## 5. Authentication

Exactly two ways to create an account (BRL-12): Google, or email/phone with a
password.

### 5.1 `POST /auth/signup` 🌐

```json
{ "name": "Aarav Sharma", "email": "aarav@example.com", "password": "correct horse battery staple" }
```

or

```json
{ "name": "Aarav Sharma", "phone": "+919876543210", "password": "correct horse battery staple" }
```

At least one of `email` or `phone` is required. Passwords are ≥ 10 characters and
checked against a breach list; no composition rules are imposed.

**201**

```json
{
  "accessToken": "eyJhbGciOiJSUzI1NiIs…",
  "expiresIn": 900,
  "user": {
    "id": "7a2b…", "name": "Aarav Sharma", "email": "aarav@example.com",
    "phone": null, "avatarUrl": null,
    "emailVerified": false, "phoneVerified": false,
    "createdAt": "2026-08-15T09:20:00.000Z"
  }
}
```

`Set-Cookie: pm_refresh=…; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth; Max-Age=2592000`

Any guest cart on the request is merged into the new account before the response
is sent.

**Errors:** `409 email_taken`, `409 phone_taken`, `400 validation_failed`
(including `password_breached`).

### 5.2 `POST /auth/login` 🌐

```json
{ "identifier": "aarav@example.com", "password": "correct horse battery staple" }
```

`identifier` is an email or a phone number. **200** with the same body as signup.

**Errors:** `401 invalid_credentials` — identical in body and timing whether the
user is unknown or the password is wrong. `429 rate_limited` after 10 attempts per
identifier per 15 minutes.

### 5.3 `POST /auth/google` 🌐

```json
{ "idToken": "eyJhbGciOiJSUzI1NiIsImtpZCI6…" }
```

The token is verified against Google's JWKS with `aud`, `iss` and expiry checked.
If its verified email matches an existing password account, the Google identity is
**linked to that user** — a second account is never created (FR-4.10).

**200** with the same body as signup, plus the guest-cart merge.

**Errors:** `401 invalid_google_token`, `401 google_email_unverified`.

### 5.4 `POST /auth/refresh` 🌐 (cookie)

Called by the frontend's HTTP interceptor after a 401. Body is empty — the
frontend sends `null`, and that is accepted.

```http
POST /api/v1/auth/refresh
Cookie: pm_refresh=…
```

**200** — and a new `pm_refresh` cookie; the old token is now dead.

```json
{ "accessToken": "eyJhbGciOiJSUzI1NiIs…", "expiresIn": 900 }
```

**401** `invalid_refresh_token` — including when an already-rotated token is
presented, which additionally revokes the entire token family (FR-4.19).

### 5.5 `POST /auth/logout` 🔒 · `GET /auth/session` 🔒

`logout` returns `204` and clears the cookie; it is safe to call without a
session. `session` returns the `user` object shown above, or `401`.

### 5.6 OTP and password reset 🌐

| Endpoint | Body | Notes |
|---|---|---|
| `POST /auth/otp/request` | `{ "phone": "+919876543210" }` | 6 digits, 10-minute TTL, 3 sends/hour/phone. Always `202`, whether or not the number exists. |
| `POST /auth/otp/verify` | `{ "phone": "…", "code": "482913" }` | Max 5 attempts. `200` sets `phoneVerified`. |
| `POST /auth/password/forgot` | `{ "identifier": "…" }` | Always `202`; never reveals existence. |
| `POST /auth/password/reset` | `{ "token": "…", "password": "…" }` | Single use, 30-minute TTL, revokes every session on success. |

---

## 6. Checkout, orders and payments

### 6.1 `POST /checkout/session` 🔒 — the login wall

The first endpoint in the purchase path that requires an account. It builds an
order **from the server-side cart**, re-reading every price (BRL-2).

```http
POST /api/v1/checkout/session
Authorization: Bearer <accessToken>
```

Body is empty. The server does not accept lines, ids, quantities or amounts from
the client — that is the point of the endpoint.

**201**

```json
{
  "orderId": "9c31e6b2-4a1f-4d55-b7e0-8a2f5c0dd913",
  "orderNumber": "ORD-2026-000412",
  "lines": [
    { "promptId": "0f4a1c2e-…", "title": "Moss-covered forest ravine at dawn",
      "price": { "amountMinor": 54900, "currency": "INR" } },
    { "promptId": "b1d9f0aa-…", "title": "Owl perched in blue hour fog",
      "price": { "amountMinor": 64900, "currency": "INR" } }
  ],
  "droppedLines": [],
  "subtotal": { "amountMinor": 119800, "currency": "INR" },
  "tax":      { "amountMinor": 0,      "currency": "INR" },
  "total":    { "amountMinor": 119800, "currency": "INR" },
  "currency": "INR",
  "availableMethods": [
    { "method": "card",       "gateway": "stripe" },
    { "method": "upi",        "gateway": "razorpay" },
    { "method": "netbanking", "gateway": "razorpay" },
    { "method": "wallet",     "gateway": "cashfree" }
  ],
  "expiresAt": "2026-08-15T09:50:00.000Z"
}
```

`availableMethods` lists only methods routable in the order's currency, so the
picker cannot offer something the server will refuse. With an INR order, PayPal is
absent by capability rather than by a special case — exactly as the frontend's own
`routableMethods` already behaves.

Calling again with an unchanged cart returns the **same** order (FR-5.9).

**Errors:** `401 unauthenticated` (this is the wall), `422 cart_empty`,
`422 already_owned`, `422 mixed_currency_cart`, `422 nothing_to_pay_for` —
every line in the cart has since been made free, so there is nothing to
charge for. A single line that turned free is dropped with `reason: "now_free"`
rather than failing the checkout.

### 6.2 Payment endpoints — shape and rules

All four groups share these rules:

| Rule | Detail |
|---|---|
| **Request body** | The frontend's canonical `PaymentRequest` (below) |
| **`Idempotency-Key`** | Required. Missing → `400`. |
| **Response body** | **Provider-native**, matching what the frontend's adapter parses |
| **Amount charged** | `order.totalMinor`. `request.amount` is advisory and logged if it differs (FR-5.14, FR-5.15). |
| **Payer** | The authenticated user. `request.customer` is used only for the provider's own receipt fields. |
| **Ownership** | `request.orderId` must be an order owned by the caller, else `404`. |

**`PaymentRequest`** — unchanged from `src/payments/domain/payment.ts`:

```json
{
  "orderId": "9c31e6b2-4a1f-4d55-b7e0-8a2f5c0dd913",
  "amount": { "amountMinor": 119800, "currency": "INR" },
  "methodType": "upi",
  "customer": { "id": "7a2b…", "email": "aarav@example.com", "name": "Aarav Sharma" },
  "idempotencyKey": "1f2e3d4c-5b6a-4988-9c0d-1e2f3a4b5c6d",
  "returnUrl": "https://promptly.app/checkout",
  "metadata": { "source": "marketplace" }
}
```

### 6.3 Stripe

The one gateway that can settle without a provider window, and therefore the path
that runs end to end in tests.

**`POST /payments/stripe/intents`** → **201**

```json
{
  "id": "pi_3QxYzAbCdEfGhIjK",
  "status": "processing",
  "client_secret": "pi_3QxYzAbCdEfGhIjK_secret_9fJk2",
  "amount": 119800,
  "currency": "inr",
  "created": 1755248400
}
```

`amount` is in minor units and `currency` is lower-cased, as Stripe returns them.

**`GET /payments/stripe/intents/:id`** → same shape, current status.
**`POST /payments/stripe/intents/:id/confirm`** → same shape after confirmation.

Statuses the adapter maps: `requires_payment_method`, `requires_action`,
`requires_confirmation`, `processing`, `succeeded`, `canceled`.

### 6.4 Razorpay

**`POST /payments/razorpay/orders`** → **201**

```json
{
  "id": "order_PxK2mNqRsT4uVw",
  "status": "created",
  "amount": 119800,
  "currency": "INR",
  "created_at": 1755248400
}
```

**`GET /payments/razorpay/orders/:id`** → same shape; `status` ∈ `created`,
`attempted`, `paid`.

**`POST /payments/razorpay/orders/:id/verify`** — the client returns the handoff
result and the server checks the signature with the key secret.

```json
{
  "razorpay_order_id": "order_PxK2mNqRsT4uVw",
  "razorpay_payment_id": "pay_PxK3aBcDeFgHiJ",
  "razorpay_signature": "8f2a…"
}
```

**200** with the order payload, `status: "paid"`. A bad signature is `400
invalid_signature` and settles nothing.

### 6.5 PayPal

Approval is a redirect, so this is the path that exercises redirect survival.

**`POST /payments/paypal/orders`** → **201**

```json
{
  "id": "5O190127TN364715T",
  "status": "CREATED",
  "purchase_units": [{ "amount": { "currency_code": "USD", "value": "1198.00" } }],
  "links": [{ "href": "https://www.sandbox.paypal.com/checkoutnow?token=5O190127TN364715T", "rel": "approve" }],
  "create_time": "2026-08-15T09:20:00Z"
}
```

PayPal quotes decimals; the adapter converts to and from minor units with integer
maths only. PayPal does not settle INR, so with the Phase 1 catalogue this group
is unreachable in production — it remains implemented and tested for the moment
the catalogue prices in another currency.

**`GET /payments/paypal/orders/:id`** → `CREATED` | `APPROVED` | `COMPLETED` | `VOIDED`.
**`POST /payments/paypal/orders/:id/capture`** → `COMPLETED` on success.

### 6.6 Cashfree

**`POST /payments/cashfree/orders`** → **201**

```json
{
  "order_id": "cf_ord_9c31e6b2",
  "cf_order_id": "2938471",
  "order_status": "ACTIVE",
  "order_amount": 1198.00,
  "order_currency": "INR",
  "payment_session_id": "session_kR2p…",
  "created_at": "2026-08-15T09:20:00Z"
}
```

Cashfree quotes `order_amount` as a decimal major-unit number; the adapter
converts. `order_status` ∈ `ACTIVE`, `PAID`, `EXPIRED`, `CANCELLED`.

**`GET /payments/cashfree/orders/:id`**, **`POST /payments/cashfree/orders/:id/verify`**
behave as the Razorpay equivalents.

### 6.7 Payment errors

| Status | Code | Cause |
|---|---|---|
| 400 | `idempotency_key_required` | Header missing |
| 402 | `payment_declined` | Provider declined; `details.providerCode` carries e.g. `card_declined` |
| 404 | `order_not_found` | Unknown order, or one belonging to another user |
| 409 | `idempotency_key_reuse` | Same key, different body |
| 409 | `request_in_progress` | Same key, original still running |
| 409 | `payment_in_progress` | Another live attempt exists on this order |
| 409 | `order_already_paid` | Terminal already |
| 410 | `order_expired` | Past the 30-minute window |
| 422 | `method_not_supported` | No enabled gateway takes that method in that currency |
| 503 | `gateway_unavailable` | Provider unreachable or circuit open — the frontend treats this as retryable |

### 6.8 `GET /orders` 🔒 · `GET /orders/:id` 🔒

```json
{
  "items": [
    {
      "id": "9c31e6b2-…",
      "orderNumber": "ORD-2026-000412",
      "status": "PAID",
      "lines": [{ "promptId": "0f4a1c2e-…", "title": "Moss-covered forest ravine at dawn",
                  "price": { "amountMinor": 54900, "currency": "INR" } }],
      "subtotal": { "amountMinor": 119800, "currency": "INR" },
      "total":    { "amountMinor": 119800, "currency": "INR" },
      "paidAt": "2026-08-15T09:24:31.882Z",
      "createdAt": "2026-08-15T09:20:00.000Z",
      "payment": { "id": "3e7c…", "gateway": "razorpay", "methodType": "upi", "status": "succeeded" },
      "receiptNumber": "AIP-2026-0007"
    }
  ],
  "page": { "page": 1, "pageSize": 20, "totalItems": 1, "totalPages": 1, "hasNext": false }
}
```

`GET /orders/:id` adds the full payment attempt history. Another user's order is
`404`, never `403`.

### 6.9 `GET /payments/history` 🔒

Every attempt, **including failures** — a buyer whose card was declined needs to
see that too.

```json
{
  "items": [
    {
      "id": "3e7c…", "orderId": "9c31e6b2-…", "orderNumber": "ORD-2026-000412",
      "gateway": "razorpay", "gatewayReference": "order_PxK2mNqRsT4uVw",
      "methodType": "upi", "status": "succeeded",
      "amount": { "amountMinor": 119800, "currency": "INR" },
      "failureCode": null, "failureMessage": null,
      "createdAt": "2026-08-15T09:20:11.000Z",
      "settledAt": "2026-08-15T09:24:31.882Z",
      "receiptNumber": "AIP-2026-0007"
    },
    {
      "id": "1a4b…", "orderId": "9c31e6b2-…", "orderNumber": "ORD-2026-000412",
      "gateway": "stripe", "gatewayReference": "pi_3QxYzAbCdEfGhIjK",
      "methodType": "card", "status": "failed",
      "amount": { "amountMinor": 119800, "currency": "INR" },
      "failureCode": "card_declined", "failureMessage": "Your card was declined.",
      "createdAt": "2026-08-15T09:19:02.000Z", "settledAt": null, "receiptNumber": null
    }
  ],
  "page": { "page": 1, "pageSize": 20, "totalItems": 2, "totalPages": 1, "hasNext": false }
}
```

Query: `?status=succeeded|failed|…`, `?gateway=`, `?from=`, `?to=`.

### 6.10 `POST /webhooks/:gateway` — providers only

Unauthenticated; the signature **is** the credential. The raw body is preserved
for verification, so these routes are excluded from the JSON body parser.

| Gateway | Signature header | Verified with |
|---|---|---|
| `stripe` | `Stripe-Signature` | `STRIPE_WEBHOOK_SECRET` |
| `razorpay` | `X-Razorpay-Signature` | `RAZORPAY_WEBHOOK_SECRET` |
| `paypal` | `PayPal-Transmission-Sig` + headers | PayPal verification API with `PAYPAL_WEBHOOK_ID` |
| `cashfree` | `x-webhook-signature` + `x-webhook-timestamp` | `CASHFREE_SECRET_KEY` |

**200** `{ "received": true }` — always, once accepted. Duplicates return
`{ "received": true, "duplicate": true }` without reprocessing.
**400** `invalid_signature` — nothing is processed.

A webhook whose amount or currency disagrees with our payment record is recorded
as `MISMATCHED`, alerted, and **does not settle** (FR-5.36).

---

## 7. Library

### 7.1 `GET /library` 🔒

Everything the caller owns, permanently. Survives logout, device change and
browser reset — this is the requirement the in-memory Zustand store cannot meet.

```json
{
  "items": [
    {
      "id": "0f4a1c2e-…",
      "title": "Moss-covered forest ravine at dawn",
      "category": "Nature",
      "price": { "amountMinor": 54900, "currency": "INR" },
      "creator": "Iris Kwan",
      "outputType": "image",
      "aspect": "3/4",
      "model": "Midjourney v6",
      "tokens": 212,
      "previewText": "A narrow ravine deep in an old-growth forest…",
      "acquiredAt": "2026-08-15T09:24:31.882Z",
      "orderId": "9c31e6b2-…",
      "orderNumber": "ORD-2026-000412",
      "receiptNumber": "AIP-2026-0007"
    }
  ],
  "page": { "page": 1, "pageSize": 24, "totalItems": 1, "totalPages": 1, "hasNext": false }
}
```

**No `promptText`.** The library says what you own; `GET /prompts/:id/full`
releases it (FR-6.12).

Query: `?category=`, `?query=`, `?sort=acquired_desc|acquired_asc|title_asc`.

---

## 8. Receipts

One per settled payment (BRL-7), sequentially numbered (BRL-8), immutable.

### 8.1 `GET /receipts` 🔒 · `GET /receipts/:number` 🔒

```json
{
  "number": "AIP-2026-0007",
  "issuedAt": "2026-08-15T09:24:31.882Z",
  "paymentId": "3e7c…",
  "gatewayReference": "order_PxK2mNqRsT4uVw",
  "gateway": "razorpay",
  "method": "upi",
  "orderNumber": "ORD-2026-000412",
  "customer": { "name": "Aarav Sharma", "email": "aarav@example.com" },
  "lines": [
    { "title": "Moss-covered forest ravine at dawn", "price": { "amountMinor": 54900, "currency": "INR" } },
    { "title": "Owl perched in blue hour fog",       "price": { "amountMinor": 64900, "currency": "INR" } }
  ],
  "subtotal": { "amountMinor": 119800, "currency": "INR" },
  "tax":      { "amountMinor": 0,      "currency": "INR" },
  "total":    { "amountMinor": 119800, "currency": "INR" },
  "pdfUrl": "/api/v1/receipts/AIP-2026-0007/pdf"
}
```

Two prompts, one payment, **one** receipt. Every figure comes from the settled
payment, not from what the checkout form hoped would happen.

### 8.2 `GET /receipts/:number/pdf` 🔒

`200 application/pdf` (or `302` to a signed URL expiring in 5 minutes).
`Content-Disposition: attachment; filename="AIP-2026-0007.pdf"`.

The PDF is generated from the same record as the JSON, so the page on screen is
the file on disk.

---

## 9. Health

| Endpoint | 200 |
|---|---|
| `GET /health` | `{ "status": "ok", "version": "1.4.0", "uptime": 84213 }` |
| `GET /health/ready` | `{ "status": "ready", "checks": { "database": "ok", "redis": "ok" } }` — `503` if either fails |
| `GET /health/features` | Which optional capabilities are live — see below |

```json
{
  "gateways": ["stripe"],
  "googleSignIn": true,
  "receiptArchive": false,
  "email": false,
  "sms": false
}
```

Provider credentials, the Google client id, the receipts bucket and the
notification keys are optional configuration, and a gateway's keys become
mandatory only by naming that gateway in `ENABLED_GATEWAYS`. This endpoint
answers the question that otherwise has none short of attempting a payment:
*I put a key in `.env` and restarted — did it take?*

Every value is a boolean or a gateway id. No secret, no key prefix, and nothing
that is not already inferable from the payment methods the checkout offers.

---

## 10. The purchase flow, end to end

```
 1  GET  /prompts?category=Nature                 🌐  browse
 2  GET  /prompts/{id}                            🌐  evaluate the preview
 3  POST /cart/items {promptId}                   👤  guest cart + pm_cart cookie
 4  POST /checkout/session                        🔒  401 → the wall
 5  POST /auth/google {idToken}                   🌐  account created, guest cart merged
 6  POST /checkout/session                        🔒  201 orderId + server-computed total
 7  POST /payments/razorpay/orders                🔒  Idempotency-Key required
      body: PaymentRequest with orderId from (6)      server charges the ORDER total
 8  (hosted checkout / redirect / 3-D Secure)         user pays
 9  POST /webhooks/razorpay                    provider  signature verified
      └─ one transaction: payment→succeeded, order→paid,
         entitlements granted, receipt AIP-2026-0007 issued, cart cleared
10  GET  /payments/razorpay/orders/{id}           🔒  polling observes "paid"
11  GET  /prompts/{id}/full                       🔒  200 { id, promptText }
12  GET  /library                                 🔒  owned, permanently
13  GET  /receipts/AIP-2026-0007/pdf              🔒  the record
```

---

## 11. Rate limits

| Scope | Limit | Response |
|---|---|---|
| Global per IP | 300 / min | `429` + `Retry-After` |
| `GET /prompts`, `/prompts/:id` | 120 / min / IP | |
| `GET /prompts/:id/full` | 60 / min / user | Blunts bulk extraction from a stolen session |
| `POST /auth/login` | 10 / 15 min / identifier, 30 / 15 min / IP | |
| `POST /auth/signup` | 5 / hour / IP | |
| `POST /auth/otp/request` | 3 / hour / phone | |
| `POST /cart/items` | 60 / min | |
| `POST /checkout/session` | 20 / min / user | |
| Payment creation | 10 / min / user | |
| Webhooks | not limited | Providers retry; throttling them causes duplicates |

Every limited response carries `X-RateLimit-Limit`, `X-RateLimit-Remaining`,
`X-RateLimit-Reset` and, on `429`, `Retry-After`.

---

## 12. Coordinated frontend changes

Four changes to `payments-web` are required. They are small, they are specific,
and each one exists because a business rule cannot be enforced without it.

### CC-1 — `GET /prompts` returns an envelope

**File:** `src/features/marketplace/api/prompts-api.ts`

```diff
-const PromptListSchema = z.array(PromptSchema);
+const PageSchema = z.object({
+  page: z.number().int().positive(),
+  pageSize: z.number().int().positive(),
+  totalItems: z.number().int().nonnegative(),
+  totalPages: z.number().int().nonnegative(),
+  hasNext: z.boolean(),
+});
+const PromptPageSchema = z.object({ items: z.array(PromptSchema), page: PageSchema });

-export async function fetchPrompts(filters: PromptFilters): Promise<Prompt[]> {
-  const { data } = await http.get('/prompts', { params: filters });
-  return PromptListSchema.parse(data);
-}
+export async function fetchPrompts(
+  filters: PromptFilters & { page?: number; pageSize?: number },
+): Promise<{ items: Prompt[]; page: PageMeta }> {
+  const { data } = await http.get('/prompts', { params: filters });
+  return PromptPageSchema.parse(data);
+}
```

`use-prompts.ts` then reads `data.items`, or moves to `useInfiniteQuery` for the
masonry gallery. **Why:** a catalogue that grows past a few hundred rows cannot be
shipped whole to a phone (FR-1.2).

### CC-2 — checkout obtains a server order id

**File:** `src/features/marketplace/hooks/use-marketplace-checkout.ts`

```diff
 function submit(lines: readonly CartLine[], subtotalAmountMinor: number) {
   setPendingLines(lines);
-  const orderId = crypto.randomUUID();
+  // The server prices the order from its own cart; the client no longer names
+  // either the id or the amount.
+  const session = await createCheckoutSession();

   flow.start({
-    orderId,
-    amount: money(subtotalAmountMinor, currency),
+    orderId: session.orderId,
+    amount: session.total,
     customer: { id: email, email, name },
     idempotencyKey: createIdempotencyKey(),
     returnUrl: `${window.location.origin}/checkout`,
     metadata: { source: 'marketplace' },
   });

-  rememberPendingOrder({ paymentId: orderId, customer: { name, email }, lines: [...lines] });
+  rememberPendingOrder({ paymentId: session.orderId, customer: { name, email }, lines: [...lines] });
 }
```

**Why:** this is the single most important change in the list. A client-minted
`crypto.randomUUID()` is not resolvable to anything the server priced, so without
it the client still names the amount and BRL-2 cannot be enforced. `amount`
remains in the request because the frontend's `PaymentRequestSchema` requires it —
the server logs a discrepancy and charges its own figure (FR-5.15).

### CC-3 — library, orders and receipts come from the API

**Files:** `src/features/marketplace/store/marketplace-store.ts` and the
components reading `purchased`, `orders`, `receipts`.

Those three arrays become TanStack Query reads of `GET /library`, `GET /orders`
and `GET /receipts`. `completeOrder` stops writing them and instead invalidates
`queryKeys.marketplace.all` once the payment settles. `cart` follows the same
path to `GET /cart`.

**Why:** everything in that store is lost on refresh. A purchase must outlive the
tab (BO-3), and the server is the only place that can know it.

### CC-4 — receipt numbers and PDFs come from the server

**Files:** `marketplace-store.ts` (`nextReceiptNumber`) and
`src/features/marketplace/lib/receipt-pdf.ts`.

`nextReceiptNumber` is deleted; the number arrives on the receipt. The receipt
modal downloads `GET /receipts/:number/pdf` instead of typesetting locally.

**Why:** a number derived from `receipts.length + 1` in one browser is not unique
across buyers — two customers would hold `AIP-2026-0001`. And a financial record
must be reproducible without a browser (FR-7.11). The existing layout logic in
`receipt-pdf.ts` is not thrown away; it is ported to the server so the document a
buyer already recognises does not change.

### What does *not* change

Everything else. The gateway adapters, `usePaymentFlow`, `pending-payment.ts`,
`pending-order.ts`, the HTTP client with its refresh interceptor, the error
taxonomy, the design system and every marketplace surface stay exactly as they
are. The backend was designed around them.

---

## 13. OpenAPI

A machine-readable specification is generated from the same Zod schemas that
validate incoming requests, so it cannot drift from behaviour:

- `openapi/openapi.json` — committed, regenerated by `npm run openapi:generate`, checked in CI
- `GET /api/v1/docs` — Swagger UI (non-production environments only)

A pull request that changes a request or response shape without regenerating the
specification fails the build.
