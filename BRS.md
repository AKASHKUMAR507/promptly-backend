# Business Requirements Specification (BRS)

**Product:** Promptly — backend services for the AI PROMPTS marketplace
**Document version:** 1.0
**Status:** Approved for design
**Owner:** Product / Engineering
**Related documents:** [SRS](./SRS.md) · [HLD](./HLD.md) · [LLD](./LLD.md) · [API](./API.md) · [DevOps](./DEVOPS.md) · [Project Guide](./PROJECT_GUIDE.md) · [Project Startup](./PROJECT_STARTUP.md)

---

## 1. Executive summary

AI PROMPTS is a marketplace that sells **prompt text**, not images. A listing shows
what a prompt produced; the words that produced it are the product. The entire
commercial premise therefore rests on one technical fact: **the prompt text must
never reach a browser that has not paid for it.**

The existing `payments-web` frontend is complete and production-quality. It has a
four-gateway payment abstraction (Stripe, Razorpay, PayPal, Cashfree), a designed
checkout, a receipt system, and a library screen. What it does not have is a
server. Today the catalogue, the payment endpoints and the entitlement check are
all simulated by MSW (Mock Service Worker) inside the browser, and the frontend
source states the limitation plainly:

> *"a real server MUST verify here that the authenticated caller has a settled
> purchase for this prompt, and 403 otherwise. The mock has no session to check,
> so it grants unconditionally — the entitlement gate is the one part of this
> feature that cannot be implemented client-side."*
> — `src/test/msw/handlers.ts`

Promptly Backend exists to close that gap and everything downstream of it: real
accounts, a real cart, real money, permanent ownership, and auditable financial
records.

**Without this backend the product cannot be sold. With it, it can.**

---

## 2. Business context

### 2.1 The problem

| Concern | Today (frontend-only) | Business consequence |
|---|---|---|
| Prompt text is served to anyone who asks | `/prompts/:id/full` grants unconditionally | The product can be taken for free. There is no business. |
| Purchases live in browser memory (Zustand) | A refresh empties the library | A paying customer loses what they bought. Refunds and churn. |
| Prices are computed in the browser and sent to the payment call | Client controls `amount` | A user can pay ₹1 for a ₹999 prompt. Direct revenue loss. |
| Receipt numbers are minted client-side | `AIP-2026-0001` restarts per browser | Two customers hold the same receipt number. Not auditable, not defensible to a tax authority. |
| No accounts exist | Checkout collects a name and email into React state | No repeat purchase, no support, no marketing, no lifetime value. |
| Payments are never verified server-side | No webhook, no signature check | A forged success response grants a free product. |

### 2.2 The opportunity

Every one of the above is solved by the same body of work, and the frontend is
already shaped to consume it — it calls `/prompts`, `/prompts/:id`,
`/prompts/:id/full`, `/payments/<gateway>/…` and `/auth/refresh` today. The
backend is not a rewrite. It is the missing half of an interface that already
exists.

---

## 3. Business objectives

| # | Objective | Measure of success |
|---|---|---|
| BO-1 | Make prompt text unsellable-around | 0 successful retrievals of `promptText` without a settled payment, verified by automated test and quarterly pen test |
| BO-2 | Take money reliably through four gateways | ≥ 99.5% of initiated payments reach a terminal state within 10 minutes; 0 payments settled without provider confirmation |
| BO-3 | Give buyers permanent ownership | 100% of settled purchases retrievable after logout, device change and browser reset |
| BO-4 | Remove all friction before the paywall | Browsing, searching, filtering and cart-adding require no account |
| BO-5 | Produce auditable financial records | Every settled payment yields exactly one receipt with a globally unique sequential number, retrievable for 7 years |
| BO-6 | Convert browsers into accounts | Signup only at checkout, two methods only (Google, or email/phone + password) |
| BO-7 | Never double-charge | 0 duplicate charges from retries, double-taps, or redirect returns |

---

## 4. Stakeholders

| Stakeholder | Interest | Primary requirements |
|---|---|---|
| **Buyer** | Wants the prompt, wants to trust the shop | BO-3, BO-4, BO-5 |
| **Creator** (prompt author) | Wants their words paid for, not leaked | BO-1 |
| **Business / Finance** | Revenue integrity, reconciliation, tax | BO-2, BO-5, BO-7 |
| **Support** | Answer "where is my purchase / my money" | BO-3, BO-5, payment audit trail |
| **Engineering** | A server that matches the client already built | All |
| **Compliance / Legal** | PCI scope, data protection, invoicing law | §7, §8 |

---

## 5. Scope

### 5.1 In scope — Phase 1 (this document)

| Ref | Capability | Business rationale |
|---|---|---|
| BR-1 | **Public gallery** — list prompts with pagination, category/attribute filtering and search, no authentication | The shop window must be open to everyone, and indexable |
| BR-2 | **Public detail** — a single listing with preview text only | Buyers must be able to evaluate before paying |
| BR-3 | **Cart** — add, remove, view; works for guests and survives login | Losing a guest's cart at the login wall is the single largest checkout drop-off |
| BR-4 | **Accounts** — Google sign-in, or email/phone + password. Exactly these two. | Minimum friction consistent with owning a purchase |
| BR-5 | **Login-gated checkout** — a purchase must belong to somebody | Ownership, receipts, support and refunds all require identity |
| BR-6 | **Payments** — four gateways, server-priced, provider-verified | Revenue |
| BR-7 | **Payment history** | Support, trust, self-service |
| BR-8 | **Receipts** — one per settled payment, sequential number, PDF | Audit, tax, buyer expectation |
| BR-9 | **Permanent library** — purchased prompts are owned for life | The thing that was actually bought |
| BR-10 | **Entitlement enforcement** — full text only to owners | The paywall itself |

### 5.2 Out of scope — Phase 1

Deferred deliberately, with the reason:

| Excluded | Reason |
|---|---|
| Creator onboarding, payouts, revenue share | No supply-side yet; the catalogue is curated and seeded |
| Subscriptions, bundles, credits | Single-purchase model must work first |
| Refunds via self-service UI | The payments layer supports refunds; the *policy* is undecided. Support-initiated only in Phase 1. |
| Reviews, ratings, favourites, follows | Social features do not affect the paywall |
| Multi-currency pricing | Catalogue is priced in INR only; the payment layer is already multi-currency and needs no change when this arrives |
| Prompt versioning / updates after purchase | Entitlement model is designed to allow it later (see LLD §4.10) |
| i18n, Sentry, saved payment methods | Listed as "not started" in the frontend's own `CLAUDE.md` |
| Tax computation (GST) | Recorded as a `taxMinor` column from day one, computed as 0. Enabling it later is a rule change, not a schema change. |

---

## 6. Business rules

These are commitments, not implementation details. The SRS turns each into a
testable requirement and the LLD into code.

| ID | Rule |
|---|---|
| **BRL-1** | Full prompt text is released only to a user holding a settled entitlement for that prompt. Every request is re-checked; no cached client claim is ever trusted. |
| **BRL-2** | The **server** determines price. A client-supplied amount is never used to charge. |
| **BRL-3** | All money is an integer in minor units (paise for INR). Floating-point money is prohibited anywhere in the system. |
| **BRL-4** | A payment is `succeeded` only when the provider says so, verified by signature or by a server-to-server fetch. A client message never settles a payment. |
| **BRL-5** | Entitlements are granted in the same database transaction that marks a payment succeeded. Either both happen or neither does. |
| **BRL-6** | Entitlements never expire and are never revoked by inactivity. A refund is a business decision recorded separately; Phase 1 does **not** revoke on refund. |
| **BRL-7** | Exactly one receipt per settled payment — not per prompt. A basket of four prompts paid once is one transaction, one document. |
| **BRL-8** | Receipt numbers are globally sequential per calendar year (`AIP-2026-0007`), never reused, never random. |
| **BRL-9** | A given idempotency key charges at most once, whatever the client does. |
| **BRL-10** | No card, UPI or bank credential ever reaches Promptly servers. Only publishable keys reach the browser; secret keys live server-side and are used only to talk to providers. |
| **BRL-11** | Browsing, searching and adding to cart require no account. Only checkout does. |
| **BRL-12** | Account creation offers exactly two paths in Phase 1: Google, or email/phone with password. No magic links, no other social providers. |
| **BRL-13** | A guest's cart survives account creation. It is merged, not discarded. |
| **BRL-14** | Every payment state change is recorded as an immutable event with its source. Financial history is append-only. |
| **BRL-15** | A prompt's price at the moment of purchase is snapshotted onto the order. Later price changes never alter a past order or receipt. |

---

## 7. Compliance and risk

### 7.1 PCI DSS

Promptly targets **SAQ A** eligibility: card data is entered exclusively into
provider-hosted fields or provider-hosted windows (Stripe Elements, Razorpay
Checkout, PayPal approval, Cashfree hosted). No PAN, CVV or track data touches
Promptly infrastructure, logs, or databases. The backend holds provider secret
keys and receives only tokens and references.

### 7.2 Data protection

| Data | Classification | Handling |
|---|---|---|
| Password | Secret | Argon2id hash only; never logged, never returned |
| Refresh token | Secret | Hashed at rest; httpOnly cookie in transit |
| Email, phone, name | PII | Encrypted in transit and at rest; exportable and erasable on request |
| Prompt text | Business-critical IP | Released only under BRL-1; excluded from all logs, error payloads and analytics |
| Payment references | Financial record | Retained 7 years; never deleted by user erasure requests (legal-basis override) |

### 7.3 Key business risks

| Risk | Impact | Mitigation |
|---|---|---|
| Prompt text leaks via an unguarded endpoint | Product becomes worthless | Single guarded release path; automated test asserting 403 for non-owners; no serializer anywhere else may include the field (LLD §4.3) |
| Client-priced checkout is exploited | Direct revenue loss | Server re-prices from its own cart before creating any payment (BRL-2) |
| Webhook forged | Free products | Signature verification on raw body, replay-protected by event id (LLD §4.7) |
| Duplicate charge after a redirect return | Chargebacks, trust loss | Idempotency keys persisted with responses; pending-payment resume path (LLD §4.6) |
| Neon connection exhaustion under load | Checkout outage | Pooled connection string + Prisma pool ceiling; documented in DevOps §6.2 |
| Provider outage | Cannot take money | Four gateways behind one interface; routing already swappable in a single frontend function |

---

## 8. Success metrics

| Metric | Target | Measured by |
|---|---|---|
| Gallery p95 response time | < 300 ms | APM |
| Checkout completion rate (login → settled) | > 70% | Funnel events |
| Guest-cart survival through signup | 100% | Integration test + funnel |
| Payments settled without provider confirmation | 0 | Reconciliation job |
| Duplicate charges | 0 | Idempotency audit |
| Unauthorised `promptText` retrievals | 0 | Security test suite |
| Library retrieval after device change | 100% | Integration test |
| Receipt number collisions | 0 | Unique constraint (structurally impossible) |

---

## 9. Delivery phases

| Phase | Contents | Exit criterion |
|---|---|---|
| **P0 — Foundation** | Repo, Docker, Neon, Prisma schema, migrations, seed from the frontend's 20-row catalogue, health checks, CI | `docker compose up` serves `/health` and a seeded `/prompts` |
| **P1 — Catalogue** | BR-1, BR-2, pagination, filters, full-text search, categories | Frontend gallery runs against the real API with MSW disabled |
| **P2 — Identity** | BR-4, JWT + refresh rotation, Google, password, phone OTP | Frontend `/auth/refresh` interceptor works unchanged |
| **P3 — Cart & checkout** | BR-3, BR-5, guest cart, merge-on-login, server re-pricing, order creation | An order exists in the database with server-derived totals |
| **P4 — Payments** | BR-6, four adapters, webhooks, idempotency, state machine | A sandbox payment on each gateway settles via webhook |
| **P5 — Ownership** | BR-9, BR-10, entitlement grant in transaction, library | `/prompts/:id/full` returns 403 for non-owners and 200 for owners |
| **P6 — Records** | BR-7, BR-8, receipts, PDF, S3 archival | One receipt per payment, sequential, downloadable |
| **P7 — Hardening** | Rate limits, observability, reconciliation job, load test, pen test | Metrics in §8 met on staging |

---

## 10. Assumptions

1. The `payments-web` frontend remains the only client in Phase 1; a mobile client would consume the same API unchanged.
2. Provider merchant accounts (Stripe, Razorpay, PayPal, Cashfree) are obtained by the business; engineering consumes sandbox credentials until then.
3. Catalogue content is curated and seeded by the business. There is no creator upload flow in Phase 1.
4. Pricing stays INR-only in Phase 1, which is why PayPal legitimately drops out of the method picker by capability rather than by a special case.
5. Email and SMS delivery use a third-party provider (transactional email, OTP SMS); the choice is an implementation detail recorded in DevOps §7.

---

## 11. Required coordinated frontend changes

The backend cannot be delivered without four small, specific changes to
`payments-web`. They are listed here because they are **business-visible
decisions**, not incidental refactors. Full technical detail is in [API §12](./API.md#12-coordinated-frontend-changes).

| ID | Change | Why the business must accept it |
|---|---|---|
| **CC-1** | `GET /prompts` returns a paginated envelope rather than a bare array | A catalogue that grows past a few hundred rows cannot be shipped whole to a phone |
| **CC-2** | Checkout calls `POST /checkout/session` to obtain a server order id before starting a payment | This is the change that enforces BRL-2 — server pricing. Without it the client still names the amount. |
| **CC-3** | Library, orders and receipts are read from the API instead of the Zustand store | This is BO-3. Purchases must outlive the tab. |
| **CC-4** | Receipt numbers and PDFs come from the server | This is BRL-8. Client-side numbering cannot be globally unique. |

Each is small, each is unavoidable, and each corresponds directly to a business
rule the product cannot ship without.
