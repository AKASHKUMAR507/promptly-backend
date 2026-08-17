import type { PaymentStatus } from '@domain/payment';
import { ConflictError } from '@platform/errors/app-error';

/**
 * The server-side authority on what a payment may do next.
 *
 * Mirrors `payments-web/src/payments/orchestration/payment-machine.ts` exactly,
 * because both halves must agree; the difference is that this one is the one
 * that counts. An illegal transition is **rejected, never applied**
 * (SRS FR-5.29) — a provider payload claiming an impossible move is a bug or an
 * attack, and either way the last thing to do is believe it.
 *
 * Note that `processing → requires_action` is illegal. Once a provider has the
 * money in hand it does not go back to asking the buyer for something, and a
 * webhook saying otherwise is out-of-order redelivery of an older event.
 */
const LEGAL: Record<PaymentStatus, readonly PaymentStatus[]> = {
  created: ['requires_action', 'processing', 'succeeded', 'failed', 'cancelled'],
  requires_action: ['processing', 'succeeded', 'failed', 'cancelled'],
  processing: ['succeeded', 'failed', 'cancelled'],
  succeeded: ['refunded', 'partially_refunded'],
  partially_refunded: ['refunded'],
  failed: [],
  cancelled: [],
  refunded: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return LEGAL[from].includes(to);
}

/**
 * Throws unless the move is legal.
 *
 * `from === to` returns quietly: a provider redelivering the event that already
 * moved us is the normal case, not an error (SRS FR-5.30).
 */
export function assertTransition(from: PaymentStatus, to: PaymentStatus): void {
  if (from === to) return;
  if (!canTransition(from, to)) {
    throw new ConflictError('illegal_payment_transition', { details: { from, to } });
  }
}
