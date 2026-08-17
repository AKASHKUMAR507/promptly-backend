import PDFDocument from 'pdfkit';
import { formatMoney } from '@domain/money';
import type { PaymentMethodType } from '@domain/payment';
import type { ReceiptView } from './receipt.view';

const MERCHANT = 'AI PROMPTS';
const MERCHANT_LINE = 'A market for the words behind AI outputs';
const SUPPORT_EMAIL = 'hello@aiprompts.example';

/**
 * Printed on white regardless of the app's theme.
 *
 * A receipt is paper. It gets filed, forwarded to an accountant and printed,
 * and a dark receipt is a page of toner. The palette, the margins and the
 * running order below are ported from the frontend's
 * `src/features/marketplace/lib/receipt-pdf.ts` so the document a buyer already
 * recognises does not change when it starts coming from the server.
 *
 * It moved here because a financial record must be reproducible in seven years
 * without a browser (SRS FR-7.11).
 */
const INK = '#12101c';
const INK_MUTED = '#6b6880';
const RULE = '#dedbe8';
const BRAND = '#6d3bff';

const MARGIN = 56;
const PAGE = { width: 595.28, height: 841.89 }; // A4 at 72 dpi
const RIGHT = PAGE.width - MARGIN;

const METHOD_LABEL: Record<PaymentMethodType, string> = {
  card: 'Card',
  upi: 'UPI',
  netbanking: 'Net banking',
  wallet: 'Wallet',
  paypal_account: 'PayPal',
  bank_transfer: 'Bank transfer',
};

/** `15 Aug 2026, 14:32` — unambiguous, and never a bare numeric date. */
function formatIssued(iso: string): string {
  const at = new Date(iso);
  const date = at.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
  const time = at.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });
  return `${date}, ${time}`;
}

/**
 * Typesets a receipt.
 *
 * Every value is read off the `ReceiptView`, which is built from the settled
 * payment — so this function cannot render a figure that was not charged. It
 * does not know whether the payment went through Stripe's sandbox or a live
 * Razorpay account, and it does not need to.
 */
export function renderReceiptPdf(receipt: ReceiptView): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: MARGIN,
      info: { Title: `${MERCHANT} receipt ${receipt.number}`, Author: MERCHANT },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const text = (
      value: string,
      x: number,
      y: number,
      options: { font?: 'sans' | 'sansBold' | 'mono'; size?: number; color?: string } = {},
    ): void => {
      doc
        .font(
          options.font === 'sansBold'
            ? 'Helvetica-Bold'
            : options.font === 'mono'
              ? 'Courier'
              : 'Helvetica',
        )
        .fontSize(options.size ?? 10)
        .fillColor(options.color ?? INK)
        .text(value, x, y, { lineBreak: false });
    };

    const textRight = (
      value: string,
      right: number,
      y: number,
      options: { font?: 'sans' | 'sansBold' | 'mono'; size?: number; color?: string } = {},
    ): void => {
      doc
        .font(
          options.font === 'sansBold'
            ? 'Helvetica-Bold'
            : options.font === 'mono'
              ? 'Courier'
              : 'Helvetica',
        )
        .fontSize(options.size ?? 10)
        .fillColor(options.color ?? INK);
      const width = doc.widthOfString(value);
      doc.text(value, right - width, y, { lineBreak: false });
    };

    const rule = (y: number): void => {
      doc.moveTo(MARGIN, y).lineTo(RIGHT, y).lineWidth(0.75).strokeColor(RULE).stroke();
    };

    let y = MARGIN;

    /* ── Masthead ──────────────────────────────────────────────────────── */
    doc.rect(MARGIN, y, 26, 26).fill(BRAND);
    text(MERCHANT, MARGIN + 38, y + 6, { font: 'sansBold', size: 15 });
    text(MERCHANT_LINE, MARGIN + 38, y + 24, { size: 8.5, color: INK_MUTED });

    textRight('RECEIPT', RIGHT, y + 4, { font: 'sansBold', size: 15 });
    textRight(receipt.number, RIGHT, y + 24, { font: 'mono', size: 9, color: INK_MUTED });

    y += 52;
    rule(y);

    /* ── Parties and payment ───────────────────────────────────────────── */
    y += 26;
    const columnTwo = MARGIN + (RIGHT - MARGIN) / 2;

    text('BILLED TO', MARGIN, y, { font: 'sansBold', size: 7.5, color: INK_MUTED });
    text('PAYMENT', columnTwo, y, { font: 'sansBold', size: 7.5, color: INK_MUTED });

    y += 16;
    text(receipt.customer.name === '' ? '—' : receipt.customer.name, MARGIN, y, { size: 10 });
    text(formatIssued(receipt.issuedAt), columnTwo, y, { size: 10 });

    y += 14;
    text(receipt.customer.email === '' ? '—' : receipt.customer.email, MARGIN, y, {
      size: 9.5,
      color: INK_MUTED,
    });
    text(`${METHOD_LABEL[receipt.method]} via ${receipt.gateway}`, columnTwo, y, {
      size: 9.5,
      color: INK_MUTED,
    });

    y += 14;
    text('Reference', columnTwo, y, { size: 9.5, color: INK_MUTED });
    text(receipt.gatewayReference, columnTwo + 56, y, { font: 'mono', size: 9 });

    /* ── Lines ─────────────────────────────────────────────────────────── */
    y += 34;
    text('DESCRIPTION', MARGIN, y, { font: 'sansBold', size: 7.5, color: INK_MUTED });
    textRight('AMOUNT', RIGHT, y, { font: 'sansBold', size: 7.5, color: INK_MUTED });

    y += 10;
    rule(y);

    for (const line of receipt.lines) {
      y += 22;
      text(truncate(doc, line.title, RIGHT - MARGIN - 140, 10), MARGIN, y, { size: 10 });
      textRight(formatMoney(line.price), RIGHT, y, { font: 'mono', size: 9.5 });
    }

    y += 14;
    rule(y);

    /* ── Total ─────────────────────────────────────────────────────────── */
    y += 26;
    text('Total paid', RIGHT - 200, y, { font: 'sansBold', size: 11 });
    textRight(formatMoney(receipt.total), RIGHT, y, { font: 'sansBold', size: 13 });

    y += 18;
    textRight('Paid in full. No amount outstanding.', RIGHT, y, { size: 8.5, color: INK_MUTED });

    /* ── Terms ─────────────────────────────────────────────────────────── */
    y += 44;
    text('WHAT YOU BOUGHT', MARGIN, y, { font: 'sansBold', size: 7.5, color: INK_MUTED });
    y += 15;
    for (const sentence of [
      'Prompt text, licensed for commercial use, modification and unlimited reuse.',
      'The prompt itself may not be resold.',
      'Refundable within 24 hours if a prompt does not reasonably reproduce its listing.',
    ]) {
      text(sentence, MARGIN, y, { size: 9, color: INK_MUTED });
      y += 13;
    }

    /* ── Footer ────────────────────────────────────────────────────────── */
    const footer = PAGE.height - MARGIN;
    rule(footer - 22);
    text(`${MERCHANT} · ${SUPPORT_EMAIL}`, MARGIN, footer - 12, { size: 8.5, color: INK_MUTED });
    textRight(`Payment ${receipt.paymentId}`, RIGHT, footer - 12, {
      font: 'mono',
      size: 8,
      color: INK_MUTED,
    });

    doc.end();
  });
}

/** Trims a title to the column width, with an ellipsis, so it cannot run into the amount. */
function truncate(doc: PDFKit.PDFDocument, value: string, maxWidth: number, size: number): string {
  doc.font('Helvetica').fontSize(size);
  if (doc.widthOfString(value) <= maxWidth) return value;

  let trimmed = value;
  while (trimmed.length > 1 && doc.widthOfString(`${trimmed}…`) > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed.trimEnd()}…`;
}
