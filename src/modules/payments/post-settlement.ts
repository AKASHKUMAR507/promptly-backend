import { logger } from '@platform/logging/logger';
import { sendEmail } from '@modules/notifications/notification.service';
import { archiveForPayment, emailReceipt } from '@modules/receipts/receipt.service';
import { alerts } from './alerts';

/**
 * Everything that happens *after* a payment is settled and committed.
 *
 * Called outside the settlement transaction, deliberately and without
 * exception. Archiving a PDF takes an S3 round trip and sending an email takes
 * a provider round trip; either inside the transaction would hold a row lock on
 * a payment across a network call, and a failure would roll back a settlement
 * that has already happened in the real world.
 *
 * So nothing in here can fail the purchase. Each step is caught, alerted and
 * moved past — the buyer owns their prompts either way, and a missing archive
 * is something an operator fixes, not something the buyer experiences.
 */
export async function runPostSettlement(paymentId: string): Promise<void> {
  await Promise.allSettled([archiveStep(paymentId), emailStep(paymentId)]);
}

async function archiveStep(paymentId: string): Promise<void> {
  try {
    await archiveForPayment(paymentId);
  } catch (cause) {
    alerts.postSettlementJobFailed({ paymentId, job: 'receipt.pdf', err: cause });
  }
}

async function emailStep(paymentId: string): Promise<void> {
  try {
    const message = await emailReceipt(paymentId);
    if (message === null) {
      logger.info({ paymentId }, 'no email address on the receipt; nothing sent');
      return;
    }

    await sendEmail({
      to: message.to,
      subject: 'Your AI PROMPTS receipt',
      text: 'Thank you for your purchase. Your receipt is attached, and your prompts are in your library.',
      attachment: { filename: 'receipt.pdf', content: message.pdf, contentType: 'application/pdf' },
    });
  } catch (cause) {
    alerts.postSettlementJobFailed({ paymentId, job: 'receipt.email', err: cause });
  }
}
