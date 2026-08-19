import type { Money } from '@domain/money';
import { fromDbGateway, fromDbMethod } from '@domain/payment';
import type { GatewayId, PaymentMethodType } from '@domain/payment';
import type { ReceiptWithOrder } from './receipt.repository';

export interface ReceiptView {
  number: string;
  issuedAt: string;
  paymentId: string;
  gatewayReference: string;
  gateway: GatewayId;
  method: PaymentMethodType;
  orderNumber: string;
  customer: { name: string; email: string };
  lines: { title: string; price: Money }[];
  subtotal: Money;
  tax: Money;
  total: Money;
  pdfUrl: string;
}

/**
 * The receipt, as both the JSON endpoint and the PDF renderer see it.
 *
 * One projection feeding both is what makes the guarantee in API.md §8.2 true —
 * "the page on screen is the file on disk". Two projections would drift, and the
 * first anyone would notice is a buyer whose PDF total disagreed with their
 * screen.
 */
export function toReceiptView(receipt: ReceiptWithOrder): ReceiptView {
  const currency = receipt.currency;

  return {
    number: receipt.number,
    issuedAt: receipt.issuedAt.toISOString(),
    paymentId: receipt.paymentId,
    gatewayReference: receipt.gatewayReference,
    gateway: fromDbGateway(receipt.gateway),
    method: fromDbMethod(receipt.methodType),
    orderNumber: receipt.order.orderNumber,
    customer: { name: receipt.customerName, email: receipt.customerEmail },
    lines: receipt.order.lines.map((line) => ({
      title: line.titleSnapshot,
      price: { amountMinor: line.unitPriceMinor, currency },
    })),
    subtotal: { amountMinor: receipt.order.subtotalMinor, currency },
    tax: { amountMinor: receipt.order.taxMinor, currency },
    // From the settled payment, not from the order: if those two ever disagree,
    // the amount that actually moved is the one that belongs on the document.
    total: { amountMinor: receipt.totalMinor, currency },
    pdfUrl: `/api/v1/receipts/${receipt.number}/pdf`,
  };
}
