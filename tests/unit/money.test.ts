import { describe, expect, it } from 'vitest';
import { fromDecimalString, money, toDecimalString } from '@domain/money';

/**
 * Money is an integer in minor units, and the conversions are integer maths.
 *
 * The cases below are the ones a float gets wrong. `11.07 * 100` is
 * 1106.9999999999998 in IEEE 754, and `Math.round` rescues that one by luck —
 * which is exactly the property a payment system must not depend on. These
 * tests exist so that anyone who "simplifies" `fromDecimalString` back into a
 * multiplication finds out immediately.
 */
describe('minor units', () => {
  it('refuses a non-integer amount', () => {
    expect(() => money(1299.5, 'INR')).toThrow(/integer/);
  });

  it('renders minor units as the decimal string providers quote', () => {
    expect(toDecimalString(119_800, 'INR')).toBe('1198.00');
    expect(toDecimalString(1107, 'USD')).toBe('11.07');
    expect(toDecimalString(5, 'USD')).toBe('0.05');
    expect(toDecimalString(0, 'INR')).toBe('0.00');
  });

  it('parses a provider decimal on the point, not through a float', () => {
    expect(fromDecimalString('1198.00', 'INR')).toBe(119_800);
    expect(fromDecimalString('11.07', 'USD')).toBe(1107);
    expect(fromDecimalString('0.05', 'USD')).toBe(5);
    expect(fromDecimalString('549', 'INR')).toBe(54_900);
    expect(fromDecimalString('549.9', 'INR')).toBe(54_990);
  });

  it('round-trips every amount in a wide range', () => {
    for (let minor = 0; minor < 20_000; minor += 7) {
      expect(fromDecimalString(toDecimalString(minor, 'INR'), 'INR')).toBe(minor);
    }
  });

  it('refuses more precision than the currency has', () => {
    expect(() => fromDecimalString('11.075', 'USD')).toThrow(/precision/);
  });

  it('refuses something that is not a decimal amount at all', () => {
    expect(() => fromDecimalString('1,198.00', 'INR')).toThrow();
    expect(() => fromDecimalString('₹1198', 'INR')).toThrow();
    expect(() => fromDecimalString('', 'INR')).toThrow();
  });
});
