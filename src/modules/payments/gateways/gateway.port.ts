import type { IncomingHttpHeaders } from 'node:http';
import type { GatewayId, PaymentMethodType, PaymentStatus } from '@domain/payment';
import type { Currency, Money } from '@domain/money';

/**
 * The contract every payment provider is reduced to.
 *
 * This is the same idea the frontend's `PaymentGateway` port encodes, on the
 * other side of the wire: application code depends on this interface and on the
 * canonical domain vocabulary, and never on a provider's name. Adding a gateway
 * is one folder and one registry line; `payment.service.ts` and
 * `settlement.service.ts` do not change. If a provider ever seems to require a
 * change in either of those files, the abstraction has been broken and that is
 * the bug — not the symptom to work around (PROJECT_GUIDE.md §10.2).
 *
 * Everything crossing this boundary is canonical: statuses are the eight in
 * `@domain/payment`, methods are the six, amounts are integer minor units. A
 * Stripe `requires_action` or a Cashfree `ACTIVE` exists only inside the
 * adapter that produced it.
 */
export interface GatewayCapabilities {
  readonly methods: readonly PaymentMethodType[];
  readonly currencies: readonly Currency[];
  readonly supportsPartialRefund: boolean;
  /** True when the buyer must visit the provider's own window or page. */
  readonly requiresHandoff: boolean;
}

export interface CreatePaymentInput {
  amount: Money;
  methodType: PaymentMethodType;
  /** Our payment id. Travels to the provider so a webhook can be traced back. */
  reference: string;
  returnUrl: string;
  customer: { id: string; email: string; name: string; phone?: string };
  metadata: Record<string, string>;
  idempotencyKey: string;
}

export interface GatewayResult {
  gatewayReference: string;
  /** Already canonical — the adapter translated it. */
  status: PaymentStatus;
  amountMinor: number;
  currency: Currency;
  /** The provider-native payload, returned to the client verbatim. */
  raw: unknown;
  failure?: { code: string; message: string };
}

export interface RefundInput {
  gatewayReference: string;
  amount: Money;
  reason: string;
  idempotencyKey: string;
}

export interface RefundResult {
  gatewayReference: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  amountMinor: number;
  currency: Currency;
  raw: unknown;
}

/**
 * What a verified webhook tells us.
 *
 * `paymentReference` is how the event finds its payment. Adapters resolve it
 * from whichever field their provider puts our reference in, so nothing outside
 * an adapter has to know that Stripe uses `metadata.paymentId` and Razorpay
 * uses `notes`.
 */
export interface VerifiedWebhook {
  valid: boolean;
  eventId: string;
  eventType: string;
  event: unknown;
  /** Present when the event concerns a specific payment. */
  paymentReference?: string;
  gatewayReference?: string;
  status?: PaymentStatus;
  amountMinor?: number;
  currency?: Currency;
  failure?: { code: string; message: string };
}

export interface GatewayPort {
  readonly id: GatewayId;
  readonly capabilities: GatewayCapabilities;

  supports(criteria: { method: PaymentMethodType; currency: Currency }): boolean;

  createPayment(input: CreatePaymentInput): Promise<GatewayResult>;
  fetchStatus(gatewayReference: string): Promise<GatewayResult>;

  /** Providers that authorise first and capture second. */
  capture?(gatewayReference: string): Promise<GatewayResult>;
  /** Razorpay and Cashfree hand the buyer back with a signature to check. */
  verifyReturn?(payload: unknown): Promise<GatewayResult>;

  refund(input: RefundInput): Promise<RefundResult>;
  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders): VerifiedWebhook;
}

/** The default `supports` — capability intersection, and nothing else. */
export function supportsFrom(
  capabilities: GatewayCapabilities,
): GatewayPort['supports'] {
  return ({ method, currency }) =>
    capabilities.methods.includes(method) && capabilities.currencies.includes(currency);
}

export type { GatewayId };
