import { describe, expect, it } from 'vitest';
import { CashfreeOrderSchema } from '@frontend/payments/gateways/cashfree/schemas';
import { PayPalOrderSchema } from '@frontend/payments/gateways/paypal/schemas';
import { RazorpayOrderSchema } from '@frontend/payments/gateways/razorpay/schemas';
import { StripeIntentSchema } from '@frontend/payments/gateways/stripe/schemas';

/**
 * The contract with the client, checked against the client's own schemas.
 *
 * These four schemas are imported from `payments-web`, not copied. Our payment
 * endpoints return **provider-native** payloads and the frontend's adapters
 * parse them with exactly these objects — so a response one of them rejects is
 * a failed build here, not a frontend bug filed three weeks later.
 *
 * The payloads below are the shapes each adapter passes through as `raw`.
 * Anything that fails to parse means either a provider changed a field or we
 * started reshaping one, and both are things this repository has to know about
 * the same day.
 */
describe('what the frontend will parse', () => {
  it('accepts a Stripe PaymentIntent', () => {
    const intent = {
      id: 'pi_3QxYzAbCdEfGhIjK',
      object: 'payment_intent',
      status: 'processing',
      client_secret: 'pi_3QxYzAbCdEfGhIjK_secret_9fJk2',
      amount: 119_800,
      // Lower-cased, as Stripe returns it. The client's adapter upper-cases.
      currency: 'inr',
      created: 1_755_248_400,
      // Extra keys are stripped by a non-strict Zod object, which is why
      // handing the SDK's whole PaymentIntent back is safe.
      livemode: false,
      metadata: { orderId: 'ord-1', paymentId: 'pay-1' },
    };

    const parsed = StripeIntentSchema.parse(intent);
    expect(parsed.amount).toBe(119_800);
    expect(parsed.currency).toBe('inr');
    expect(parsed).not.toHaveProperty('metadata');
  });

  it('accepts a Stripe decline, with the error the buyer needs', () => {
    const parsed = StripeIntentSchema.parse({
      id: 'pi_1',
      status: 'canceled',
      client_secret: 'pi_1_secret',
      amount: 54_900,
      currency: 'inr',
      created: 1_755_248_400,
      last_payment_error: { code: 'card_declined', message: 'Your card was declined.' },
    });

    expect(parsed.last_payment_error?.code).toBe('card_declined');
  });

  it('accepts a Razorpay order, in minor units', () => {
    const parsed = RazorpayOrderSchema.parse({
      id: 'order_PxK2mNqRsT4uVw',
      status: 'created',
      // Razorpay quotes the same minor unit we do — no conversion anywhere.
      amount: 119_800,
      currency: 'INR',
      created_at: 1_755_248_400,
      notes: { paymentId: 'pay-1' },
    });

    expect(parsed.amount).toBe(119_800);
    expect(parsed.currency).toBe('INR');
  });

  it('accepts a PayPal order, quoted as a decimal string', () => {
    const parsed = PayPalOrderSchema.parse({
      id: '5O190127TN364715T',
      status: 'CREATED',
      purchase_units: [{ amount: { currency_code: 'USD', value: '1198.00' } }],
      links: [
        { href: 'https://www.sandbox.paypal.com/checkoutnow?token=5O190127TN364715T', rel: 'approve' },
      ],
      create_time: '2026-08-15T09:20:00Z',
    });

    expect(parsed.purchase_units[0].amount.value).toBe('1198.00');
  });

  it('accepts a Cashfree order, quoted as a decimal number', () => {
    const parsed = CashfreeOrderSchema.parse({
      order_id: 'promptly_pay-1',
      cf_order_id: '2938471',
      order_status: 'ACTIVE',
      order_amount: 1198.0,
      order_currency: 'INR',
      payment_session_id: 'session_kR2p',
      created_at: '2026-08-15T09:20:00Z',
    });

    expect(parsed.order_amount).toBe(1198);
  });

  it('rejects a Cashfree status the client does not know', () => {
    // TERMINATION_REQUESTED is a real Cashfree status and is NOT in the
    // client's enum, which is why the adapter normalises it to TERMINATED
    // before the payload leaves us. This test is what makes that normalisation
    // provably necessary rather than defensive.
    expect(() =>
      CashfreeOrderSchema.parse({
        order_id: 'promptly_pay-1',
        cf_order_id: '2938471',
        order_status: 'TERMINATION_REQUESTED',
        order_amount: 1198.0,
        order_currency: 'INR',
        created_at: '2026-08-15T09:20:00Z',
      }),
    ).toThrow();
  });
});
