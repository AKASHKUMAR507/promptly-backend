import { NotFoundError } from '@platform/errors/app-error';
import { archive } from './receipt-archive';
import { renderReceiptPdf } from './receipt-pdf';
import * as receiptRepository from './receipt.repository';
import { toReceiptView, type ReceiptView } from './receipt.view';

export async function getReceipt(number: string, userId: string): Promise<ReceiptView> {
  const receipt = await receiptRepository.byNumberForUser(number, userId);
  if (receipt === null) throw new NotFoundError('receipt_not_found');
  return toReceiptView(receipt);
}

export async function listReceipts(
  userId: string,
  page: number,
  pageSize: number,
): Promise<{ items: ReceiptView[]; totalItems: number }> {
  const { rows, totalItems } = await receiptRepository.listForUser(userId, page, pageSize);
  return { items: rows.map(toReceiptView), totalItems };
}

/**
 * The PDF for a receipt.
 *
 * Rendered on demand, from the same `ReceiptView` the JSON endpoint returns —
 * which is what makes "the page on screen is the file on disk" true rather than
 * aspirational. There is no "your receipt is being prepared" state, because
 * there is no state to wait for: the render is deterministic and the archive is
 * a side effect.
 */
export async function getReceiptPdf(
  number: string,
  userId: string,
): Promise<{ view: ReceiptView; pdf: Buffer }> {
  const receipt = await receiptRepository.byNumberForUser(number, userId);
  if (receipt === null) throw new NotFoundError('receipt_not_found');

  const view = toReceiptView(receipt);
  const pdf = await renderReceiptPdf(view);

  // Opportunistic: if the post-settlement job has not archived this one yet,
  // serving it is a good moment to.
  if (receipt.pdfKey === null) {
    const key = await archive(receipt.number, receipt.issuedAt, pdf);
    if (key !== null) await receiptRepository.attachPdf(receipt.id, key);
  }

  return { view, pdf };
}

/** Called after settlement commits. Failure here never touches the payment. */
export async function archiveForPayment(paymentId: string): Promise<void> {
  const receipt = await receiptRepository.byPaymentId(paymentId);
  if (receipt === null) throw new NotFoundError('receipt_not_found');

  const pdf = await renderReceiptPdf(toReceiptView(receipt));
  const key = await archive(receipt.number, receipt.issuedAt, pdf);
  if (key !== null) await receiptRepository.attachPdf(receipt.id, key);
}

export async function emailReceipt(paymentId: string): Promise<{ to: string; pdf: Buffer } | null> {
  const receipt = await receiptRepository.byPaymentId(paymentId);
  if (receipt === null || receipt.customerEmail === '') return null;

  const pdf = await renderReceiptPdf(toReceiptView(receipt));
  return { to: receipt.customerEmail, pdf };
}

export type { ReceiptView };
