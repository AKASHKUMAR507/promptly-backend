import type { Money } from '@domain/money';
import type { GatewayId, PaymentRequest, PaymentStatus } from '@domain/payment';
import {
  ConflictError,
  GoneError,
  NotFoundError,
  UnprocessableError,
} from '@platform/errors/app-error';
import { isUniqueViolation } from '@platform/db/transaction';
import { logger } from '@platform/logging/logger';
import * as orderRepository from '@modules/checkout/order.repository';
import * as userRepository from '@modules/identity/user.repository';
import { gatewayRegistry } from './gateways/gateway.registry';
import type { GatewayResult } from './gateways/gateway.port';
import { canTransition } from './payment-machine';
import * as paymentRepository from './payment.repository';
import type { PaymentRecord } from './payment.repository';
import { settlePayment } from './settlement.service';

export interface CreatePaymentInput {
  userId: string;
  gateway: GatewayId;
  request: PaymentRequest;
  idempotencyKey: string;
}

export interface CreatePaymentOutput {
  payment: PaymentRecord;
  /** Provider-native, returned to the client verbatim for its own adapter to parse. */
  providerPayload: unknown;
}

async function customerFor(userId: string, fallback: PaymentRequest['customer']) {
  const user = await userRepository.byId(userId);
  if (user === null) throw new NotFoundError('user_not_found');
  return {
    id: user.id,
    email: user.email ?? fallback.email,
    name: user.name,
    ...(user.phone === null ? {} : { phone: user.phone }),
  };
}

/**
 * Loads the order and establishes that it can still be paid.
 *
 * Scoped by `userId` inside the query, so another buyer's order is simply not
 * found — a 404, never a 403 (SRS FR-4.30).
 */
async function payableOrder(orderId: string, userId: string) {
  const order = await orderRepository.findForUser(orderId, userId);
  if (order === null) throw new NotFoundError('order_not_found');
  if (order.status === 'PAID') throw new ConflictError('order_already_paid');
  if (order.status === 'CANCELLED' || order.status === 'EXPIRED') {
    throw new GoneError('order_expired');
  }
  if (order.expiresAt < new Date()) throw new GoneError('order_expired');
  return order;
}

/**
 * Starts a payment.
 *
 * The three things this function is for:
 *
 * 1. **The server prices it.** `request.amount` is read, compared, logged when
 *    it differs — and never used. The charge is `order.totalMinor`, which
 *    `createCheckoutSession` computed from the catalogue. This is BRL-2, and it
 *    is the reason `POST /checkout/session` takes no body.
 * 2. **The attempt is recorded before the provider is called.** A crash between
 *    the two leaves a `created` row for reconciliation to resolve, rather than
 *    money moved with nothing to show for it.
 * 3. **The provider is reached through the port.** Nothing here knows which
 *    gateway it is talking to beyond the id it was handed.
 */
export async function createPayment(input: CreatePaymentInput): Promise<CreatePaymentOutput> {
  const order = await payableOrder(input.request.orderId, input.userId);

  // ── BRL-2. The client named an amount; we do not use it. ─────────────────
  if (input.request.amount.amountMinor !== order.totalMinor) {
    logger.warn(
      {
        orderId: order.id,
        userId: input.userId,
        clientAmountMinor: input.request.amount.amountMinor,
        serverAmountMinor: order.totalMinor,
      },
      'client amount differs from server order total; charging server total',
    );
  }

  const charge: Money = {
    amountMinor: order.totalMinor,
    currency: order.currency,
  };

  const gateway = gatewayRegistry.get(input.gateway);
  if (!gateway.supports({ method: input.request.methodType, currency: charge.currency })) {
    throw new UnprocessableError('method_not_supported', {
      userMessage: 'That payment method is not available for this order.',
    });
  }

  const payment = await paymentRepository
    .create({
      orderId: order.id,
      userId: input.userId,
      gateway: input.gateway,
      methodType: input.request.methodType,
      amountMinor: charge.amountMinor,
      currency: charge.currency,
      idempotencyKey: input.idempotencyKey,
    })
    .catch((cause: unknown) => {
      // `payments_one_live_per_order` — another attempt on this order is still
      // in flight. Two tabs, one order, one charge.
      if (isUniqueViolation(cause)) {
        throw new ConflictError('payment_in_progress', {
          userMessage: 'A payment for this order is already in progress.',
        });
      }
      throw cause;
    });

  const result = await gateway.createPayment({
    amount: charge,
    methodType: input.request.methodType,
    reference: payment.id,
    returnUrl: input.request.returnUrl,
    customer: await customerFor(input.userId, input.request.customer),
    metadata: { ...input.request.metadata, orderId: order.id, paymentId: payment.id },
    idempotencyKey: input.idempotencyKey,
  });

  await paymentRepository.attachReference(payment.id, result.gatewayReference);
  await paymentRepository.transitionTo(payment, result.status, 'API', result.raw, result.failure);
  await orderRepository.setStatus(order.id, 'AWAITING_PAYMENT');

  // Stripe can settle inside this single call. Settling here rather than
  // waiting for the webhook is not a shortcut around the webhook — it is the
  // same `settlePayment` transaction, and the webhook that follows finds the
  // work already done and does nothing.
  if (result.status === 'succeeded') {
    await settleFromResult(payment.id, result, 'API');
  }

  return {
    payment: { ...payment, gatewayReference: result.gatewayReference, status: result.status },
    providerPayload: result.raw,
  };
}

/**
 * Re-reads a payment from the provider and applies whatever it says.
 *
 * This backs `GET /payments/:gateway/...`, which the frontend polls. Polling is
 * the source of truth for the client, but not for us: the client sees what the
 * provider currently reports, and the money only moves through `settlePayment`.
 */
export async function refreshStatus(
  gatewayId: GatewayId,
  gatewayReference: string,
  userId: string,
): Promise<{ payment: PaymentRecord | null; providerPayload: unknown }> {
  const gateway = gatewayRegistry.get(gatewayId);
  const result = await gateway.fetchStatus(gatewayReference);

  const payment = await paymentRepository.byGatewayReference(gatewayId, gatewayReference);
  if (payment === null || payment.userId !== userId) {
    // The provider answered about a reference we do not have, or do not have
    // for this caller. Their payload is returned so the client's own adapter
    // can render something, but nothing is written.
    return { payment: null, providerPayload: result.raw };
  }

  await applyResult(payment, result, 'POLL');
  return { payment: await paymentRepository.byId(payment.id), providerPayload: result.raw };
}

/**
 * Completes a provider handoff.
 *
 * Razorpay signs its return and Cashfree does not, so each adapter decides what
 * counts as evidence; by the time a `GatewayResult` comes back here, it has
 * been established.
 */
export async function verifyReturn(
  gatewayId: GatewayId,
  gatewayReference: string,
  payload: unknown,
  userId: string,
): Promise<{ payment: PaymentRecord | null; providerPayload: unknown }> {
  const gateway = gatewayRegistry.get(gatewayId);
  if (gateway.verifyReturn === undefined) {
    throw new UnprocessableError('verification_not_supported');
  }

  const result = await gateway.verifyReturn(payload);

  const payment = await paymentRepository.byGatewayReference(gatewayId, gatewayReference);
  if (payment === null || payment.userId !== userId) throw new NotFoundError('payment_not_found');

  await applyResult(payment, result, 'API');
  return { payment: await paymentRepository.byId(payment.id), providerPayload: result.raw };
}

/**
 * Captures an authorised payment (PayPal).
 *
 * `APPROVED` is agreement, not money. This is the call that makes it money, and
 * it is why PayPal maps `APPROVED` to `requires_action` rather than to
 * `succeeded`.
 */
export async function capture(
  gatewayId: GatewayId,
  gatewayReference: string,
  userId: string,
): Promise<{ payment: PaymentRecord | null; providerPayload: unknown }> {
  const gateway = gatewayRegistry.get(gatewayId);
  if (gateway.capture === undefined) throw new UnprocessableError('capture_not_supported');

  const payment = await paymentRepository.byGatewayReference(gatewayId, gatewayReference);
  if (payment === null || payment.userId !== userId) throw new NotFoundError('payment_not_found');

  const result = await gateway.capture(gatewayReference);
  await applyResult(payment, result, 'API');
  return { payment: await paymentRepository.byId(payment.id), providerPayload: result.raw };
}

/**
 * The one place a `GatewayResult` becomes a state change.
 *
 * Success routes through `settlePayment` — the same transaction the webhook
 * uses — so there is exactly one code path that grants an entitlement, and it
 * cannot be reached by accident from a polling loop.
 */
async function applyResult(
  payment: PaymentRecord,
  result: GatewayResult,
  source: 'API' | 'POLL' | 'RECONCILIATION',
): Promise<void> {
  if (result.status === 'succeeded') {
    await settleFromResult(payment.id, result, source);
    return;
  }

  if (result.status === payment.status) return;
  // An out-of-order or impossible report is recorded by not being applied.
  // `assertTransition` would throw; here the honest answer is to leave the
  // payment where it is and let reconciliation ask the provider again.
  if (!canTransition(payment.status, result.status)) {
    logger.warn(
      { paymentId: payment.id, from: payment.status, to: result.status, source },
      'provider reported an illegal transition; ignored',
    );
    return;
  }

  await paymentRepository.transitionTo(payment, result.status, source, result.raw, result.failure);
}

function settleFromResult(
  paymentId: string,
  result: GatewayResult,
  source: 'API' | 'POLL' | 'RECONCILIATION' | 'WEBHOOK',
): Promise<boolean> {
  return settlePayment(paymentId, {
    amountMinor: result.amountMinor,
    currency: result.currency,
    gatewayReference: result.gatewayReference,
    raw: result.raw,
    source,
  });
}

export type { PaymentRecord, PaymentStatus };
