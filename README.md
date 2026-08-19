# Promptly Backend — Documentation

The API for **AI PROMPTS**, a marketplace that sells prompt text. A listing shows
what a prompt produced; the words themselves stay on this server until a purchase
is verified.

Its client is [`payments-web`](../payments-web) — a complete React frontend with a
four-gateway payment abstraction, a designed checkout, receipts and a library. It
has no server. This is that server, designed to the interface the frontend
already speaks.

**Stack:** Node 20 · Express 4 · TypeScript strict · Prisma · Neon PostgreSQL 16 ·
Redis 7 · Zod · Docker · AWS ECS Fargate.

---

## The documents

| Document | Answers |
|---|---|
| [**BRS.md**](./BRS.md) | Why this exists, what the business needs, the fifteen business rules, delivery phases |
| [**SRS.md**](./SRS.md) | Every functional and non-functional requirement, numbered and testable, with a traceability matrix |
| [**HLD.md**](./HLD.md) | Architecture, module decomposition, the key flows, technology decisions and why |
| [**LLD.md**](./LLD.md) | File layout, the full Prisma schema, the SQL constraints, and the algorithms — normative code |
| [**API.md**](./API.md) | Every endpoint with real request and response bodies, errors, rate limits, and the frontend changes required |
| [**DEVOPS.md**](./DEVOPS.md) | Dockerfile, CI/CD, AWS topology, Neon pooling, observability, runbooks, cost |
| [**PROJECT_GUIDE.md**](./PROJECT_GUIDE.md) | How to work in this repo: invariants, layer rules, standards, recipes. **Read first, every session.** |
| [**PROJECT_STARTUP.md**](./PROJECT_STARTUP.md) | From an empty folder to a settled payment, with a verification gate at each step |

**Reading order:** `PROJECT_GUIDE` → `BRS` → `SRS` → `HLD` → `LLD` → `API`.
To start building: `PROJECT_STARTUP`.

---

## What the backend must deliver

| # | Capability | Where it is specified |
|---|---|---|
| 1 | Public gallery — pagination, filtering, search, no auth | [API §3.1](./API.md#31-get-prompts--gallery-), [SRS FR-1](./SRS.md#fr-1--catalogue--public-gallery) |
| 2 | Item detail | [API §3.2](./API.md#32-get-promptsid--detail-), [SRS FR-2](./SRS.md#fr-2--catalogue--item-detail) |
| 3 | Add to cart — works for guests | [API §4](./API.md#4-cart), [SRS FR-3](./SRS.md#fr-3--cart) |
| 4 | Login required at checkout; Google **or** email/phone + password | [API §5–6.1](./API.md#5-authentication), [SRS FR-4](./SRS.md#fr-4--identity-and-access) |
| 5 | Payment flow, history, receipts | [API §6, §8](./API.md#6-checkout-orders-and-payments), [SRS FR-5, FR-7](./SRS.md#fr-5--checkout-orders-and-payments) |
| 6 | Purchases in the library, permanently | [API §7](./API.md#7-library), [SRS FR-6](./SRS.md#fr-6--entitlements-and-library) |

---

## The one thing that matters

> Full prompt text leaves this server through exactly one function, and that
> function reads an entitlement row every single time.

The frontend's mock server says so itself:

> *"a real server MUST verify here that the authenticated caller has a settled
> purchase for this prompt, and 403 otherwise… the entitlement gate is the one
> part of this feature that cannot be implemented client-side."*
> — `payments-web/src/test/msw/handlers.ts`

That gate is [`SRS FR-6`](./SRS.md#fr-6--entitlements-and-library),
[`LLD §4.9`](./LLD.md#49-entitlement-release--the-paywall), and the test in
[`Project Guide §9.3`](./PROJECT_GUIDE.md#93-the-test-that-must-never-be-deleted)
that must never be deleted.

---

## Four frontend changes are required

The backend is not a rewrite of the frontend, but four things must change there,
each because a business rule cannot be enforced otherwise. Full diffs in
[API §12](./API.md#12-coordinated-frontend-changes).

| | Change | Why |
|---|---|---|
| **CC-1** | `GET /prompts` returns a paginated envelope | A growing catalogue cannot ship whole to a phone |
| **CC-2** | Checkout gets its order id from `POST /checkout/session` | This is what makes server-side pricing possible |
| **CC-3** | Library, orders and receipts read from the API | Purchases must outlive the browser tab |
| **CC-4** | Receipt numbers and PDFs come from the server | Client-side numbering is not globally unique |

Everything else in `payments-web` stays as it is.

---

## Status

📄 **Design complete. No code written yet.** These eight documents are the
specification; [PROJECT_STARTUP.md](./PROJECT_STARTUP.md) is the build order.

