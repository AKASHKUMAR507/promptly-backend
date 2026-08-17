import { z } from 'zod';

/**
 * Money is always an integer in the currency's minor unit.
 *
 * Mirrors `payments-web/src/payments/domain/money.ts` deliberately: both halves
 * of the system must agree, byte for byte, on what an amount is. Floats are
 * never used — 0.1 + 0.2 is not a rounding curiosity when it is someone's card
 * being charged.
 */
export const CurrencySchema = z.enum(['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD']);
export type Currency = z.infer<typeof CurrencySchema>;

export const MoneySchema = z.object({
  /** Integer amount in minor units, e.g. 129900 == ₹1,299.00. */
  amountMinor: z.number().int().nonnegative(),
  currency: CurrencySchema,
});
export type Money = z.infer<typeof MoneySchema>;

/** Currencies with no minor unit. None of ours, but the concept is real. */
const ZERO_DECIMAL: ReadonlySet<Currency> = new Set<Currency>();

export function minorUnitExponent(currency: Currency): number {
  return ZERO_DECIMAL.has(currency) ? 0 : 2;
}

export function money(amountMinor: number, currency: Currency): Money {
  if (!Number.isInteger(amountMinor)) {
    throw new Error(`Money must be an integer in minor units, received ${amountMinor}`);
  }
  return { amountMinor, currency };
}

export function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new Error(`Currency mismatch: ${a.currency} vs ${b.currency}`);
  }
}

/**
 * A human-readable amount: `₹1,299.00`.
 *
 * Mirrors the frontend's `formatMoney`, so the total on a receipt PDF rendered
 * here reads exactly like the total the buyer saw at checkout. The only
 * division happens inside `Intl.NumberFormat`, over the major-unit decimal
 * string that `toDecimalString` produced with integer maths.
 */
export function formatMoney(amount: Money, locale = 'en-IN'): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: amount.currency,
    minimumFractionDigits: minorUnitExponent(amount.currency),
  }).format(Number(toDecimalString(amount.amountMinor, amount.currency)));
}

/**
 * Minor units → the decimal string PayPal and Cashfree quote.
 *
 * Integer maths only. `(amountMinor / 100).toFixed(2)` would route the value
 * through a float, which is the exact class of bug this module exists to make
 * impossible.
 */
export function toDecimalString(amountMinor: number, currency: Currency): string {
  const exponent = minorUnitExponent(currency);
  if (exponent === 0) return String(amountMinor);
  const divisor = 10 ** exponent;
  const major = Math.trunc(amountMinor / divisor);
  const minor = Math.abs(amountMinor % divisor);
  return `${major}.${String(minor).padStart(exponent, '0')}`;
}

/**
 * The decimal string a provider quoted → minor units.
 *
 * Parses on the decimal point rather than multiplying a parsed float:
 * `Math.round(parseFloat('1198.00') * 100)` happens to work and
 * `Math.round(parseFloat('11.07') * 100)` is 1107 only by luck of the binary
 * representation. This never relies on luck.
 */
export function fromDecimalString(value: string, currency: Currency): number {
  const exponent = minorUnitExponent(currency);
  const trimmed = value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Not a decimal amount: "${value}"`);
  }

  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [whole = '0', fraction = ''] = unsigned.split('.');

  const padded = fraction.padEnd(exponent, '0');
  if (padded.length > exponent) {
    throw new Error(`"${value}" has more precision than ${currency} supports`);
  }

  const minor = Number(whole) * 10 ** exponent + Number(padded === '' ? '0' : padded);
  return negative ? -minor : minor;
}
