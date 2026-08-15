import { z } from 'zod';
import { MoneySchema } from './money';

/**
 * The canonical payment vocabulary, mirroring
 * `payments-web/src/payments/domain/payment.ts`.
 *
 * Providers report their own words — Stripe `requires_action`, Razorpay
 * `created`, PayPal `APPROVED`, Cashfree `ACTIVE`. Adapters translate into
 * exactly these states and nothing else sees a provider status.
 *
 * The wire form is lower_snake because that is what the frontend parses; the
 * database enum is UPPER_SNAKE because that is Prisma's convention. The two
 * mappers at the bottom of this file are the only place the difference exists.
 */
export const PaymentStatusSchema = z.enum([
  'created',
  'requires_action',
  'processing',
  'succeeded',
  'failed',
  'cancelled',
  'refunded',
  'partially_refunded',
]);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const TERMINAL_STATUSES: ReadonlySet<PaymentStatus> = new Set<PaymentStatus>([
  'succeeded',
  'failed',
  'cancelled',
  'refunded',
]);

export function isTerminal(status: PaymentStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export const PaymentMethodTypeSchema = z.enum([
  'card',
  'upi',
  'netbanking',
  'wallet',
  'paypal_account',
  'bank_transfer',
]);
export type PaymentMethodType = z.infer<typeof PaymentMethodTypeSchema>;

export const GatewayIdSchema = z.enum(['stripe', 'razorpay', 'paypal', 'cashfree']);
export type GatewayId = z.infer<typeof GatewayIdSchema>;

/**
 * What the client asks for.
 *
 * Accepted verbatim from `payments-web` so its adapters need no change. Note
 * what the server does with two of these fields: `amount` is advisory and is
 * logged when it disagrees with the order (BRL-2), and `customer` is used only
 * for the provider's own receipt fields — the payer is the authenticated user.
 */
export const PaymentRequestSchema = z.object({
  orderId: z.string().min(1),
  amount: MoneySchema,
  methodType: PaymentMethodTypeSchema,
  customer: z.object({
    id: z.string().min(1),
    email: z.string().email(),
    name: z.string().min(1),
    phone: z.string().optional(),
  }),
  idempotencyKey: z.string().uuid(),
  returnUrl: z.string().url(),
  metadata: z.record(z.string()).default({}),
});
export type PaymentRequest = z.infer<typeof PaymentRequestSchema>;

/* ── Wire ⇄ database enum mapping ─────────────────────────────────────────── */

export type DbPaymentStatus =
  | 'CREATED'
  | 'REQUIRES_ACTION'
  | 'PROCESSING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

export type DbMethodType =
  | 'CARD'
  | 'UPI'
  | 'NETBANKING'
  | 'WALLET'
  | 'PAYPAL_ACCOUNT'
  | 'BANK_TRANSFER';

export type DbGatewayId = 'STRIPE' | 'RAZORPAY' | 'PAYPAL' | 'CASHFREE';

export const toDbStatus = (s: PaymentStatus): DbPaymentStatus =>
  s.toUpperCase() as DbPaymentStatus;
export const fromDbStatus = (s: DbPaymentStatus): PaymentStatus =>
  s.toLowerCase() as PaymentStatus;

export const toDbMethod = (m: PaymentMethodType): DbMethodType => m.toUpperCase() as DbMethodType;
export const fromDbMethod = (m: DbMethodType): PaymentMethodType =>
  m.toLowerCase() as PaymentMethodType;

export const toDbGateway = (g: GatewayId): DbGatewayId => g.toUpperCase() as DbGatewayId;
export const fromDbGateway = (g: DbGatewayId): GatewayId => g.toLowerCase() as GatewayId;
