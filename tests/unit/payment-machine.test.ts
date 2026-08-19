import { describe, expect, it } from 'vitest';
import type { PaymentStatus } from '@domain/payment';
import { assertTransition, canTransition } from '@modules/payments/payment-machine';

/**
 * The transition table, asserted rather than described.
 *
 * The table in LLD.md §4.5 is normative and this file is the copy that fails a
 * build. Every cell matters, but two rows carry the whole argument:
 * terminal states go nowhere, and `processing` never goes back to
 * `requires_action`.
 */
describe('the payment state machine', () => {
  it('lets a fresh payment go anywhere reasonable', () => {
    for (const to of ['requires_action', 'processing', 'succeeded', 'failed', 'cancelled'] as const) {
      expect(canTransition('created', to)).toBe(true);
    }
  });

  it('never lets a provider walk a payment back to requires_action', () => {
    // Once a provider has the money in hand it does not go back to asking the
    // buyer for something. A payload claiming otherwise is out-of-order
    // redelivery of an older event, or an attack.
    expect(canTransition('processing', 'requires_action')).toBe(false);
    expect(canTransition('succeeded', 'requires_action')).toBe(false);
  });

  it('treats terminal as terminal', () => {
    const terminal: PaymentStatus[] = ['failed', 'cancelled', 'refunded'];
    const anything: PaymentStatus[] = [
      'created',
      'requires_action',
      'processing',
      'succeeded',
      'failed',
      'cancelled',
      'refunded',
      'partially_refunded',
    ];

    for (const from of terminal) {
      for (const to of anything) {
        if (from === to) continue;
        expect(canTransition(from, to)).toBe(false);
      }
    }
  });

  it('allows only refunds out of succeeded', () => {
    expect(canTransition('succeeded', 'refunded')).toBe(true);
    expect(canTransition('succeeded', 'partially_refunded')).toBe(true);
    expect(canTransition('succeeded', 'failed')).toBe(false);
    expect(canTransition('succeeded', 'cancelled')).toBe(false);
  });

  it('treats a redelivered event as a no-op, not an error', () => {
    // The single most common webhook case in production.
    expect(() => assertTransition('succeeded', 'succeeded')).not.toThrow();
    expect(() => assertTransition('failed', 'failed')).not.toThrow();
  });

  it('rejects an illegal move rather than applying it', () => {
    expect(() => assertTransition('failed', 'succeeded')).toThrow(/illegal_payment_transition/);
  });
});
