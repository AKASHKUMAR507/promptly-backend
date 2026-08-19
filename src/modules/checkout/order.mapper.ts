import type { Money } from '@domain/money';
import { fromDbGateway, fromDbMethod, fromDbStatus } from '@domain/payment';
import type { DbGatewayId, DbMethodType, DbPaymentStatus } from '@domain/payment';
import type { OrderListRow } from './order.repository';

export interface OrderView {
  id: string;
  orderNumber: string;
  status: string;
  lines: { promptId: string; title: string; price: Money }[];
  subtotal: Money;
  tax: Money;
  total: Money;
  paidAt: string | null;
  createdAt: string;
  expiresAt: string;
  payment: {
    id: string;
    gateway: string;
    methodType: string;
    status: string;
  } | null;
  receiptNumber: string | null;
}

/**
 * An order as the buyer sees it.
 *
 * `payment` is the most recent attempt, which is the one the order screen is
 * about. The full attempt history — including the declines — is on the detail
 * endpoint and on `GET /payments/history`, because a buyer whose card was
 * refused twice needs to be able to see that rather than wonder.
 */
export function toOrderView(order: OrderListRow): OrderView {
  const currency = order.currency;
  const latest = order.payments[0];

  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    lines: order.lines.map((line) => ({
      promptId: line.promptId,
      title: line.titleSnapshot,
      price: { amountMinor: line.unitPriceMinor, currency },
    })),
    subtotal: { amountMinor: order.subtotalMinor, currency },
    tax: { amountMinor: order.taxMinor, currency },
    total: { amountMinor: order.totalMinor, currency },
    paidAt: order.paidAt === null ? null : order.paidAt.toISOString(),
    createdAt: order.createdAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    payment:
      latest === undefined
        ? null
        : {
            id: latest.id,
            gateway: fromDbGateway(latest.gateway as DbGatewayId),
            methodType: fromDbMethod(latest.methodType as DbMethodType),
            status: fromDbStatus(latest.status as DbPaymentStatus),
          },
    receiptNumber: order.receipt?.number ?? null,
  };
}

export interface OrderDetailView extends OrderView {
  attempts: {
    id: string;
    gateway: string;
    methodType: string;
    status: string;
    failureCode: string | null;
    failureMessage: string | null;
    createdAt: string;
    settledAt: string | null;
  }[];
}

export function toOrderDetailView(order: OrderListRow): OrderDetailView {
  return {
    ...toOrderView(order),
    attempts: order.payments.map((payment) => ({
      id: payment.id,
      gateway: fromDbGateway(payment.gateway as DbGatewayId),
      methodType: fromDbMethod(payment.methodType as DbMethodType),
      status: fromDbStatus(payment.status as DbPaymentStatus),
      failureCode: payment.failureCode,
      failureMessage: payment.failureMessage,
      createdAt: payment.createdAt.toISOString(),
      settledAt: payment.settledAt === null ? null : payment.settledAt.toISOString(),
    })),
  };
}
