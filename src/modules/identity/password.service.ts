import argon2 from 'argon2';
import { ValidationError } from '@platform/errors/app-error';

export const PASSWORD_MIN_LENGTH = 10;

/**
 * argon2id, memory-hard.
 *
 * 64 MiB and three passes is the floor OWASP publishes and PROJECT_GUIDE.md §5
 * fixes. Cheaper parameters would make an offline attack on a stolen hash dump
 * tractable, which is the only scenario this cost is paying for.
 */
const ARGON_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65_536, // KiB → 64 MiB
  timeCost: 3,
  parallelism: 1,
} as const;

/**
 * Passwords known to be worthless.
 *
 * Length is the only composition rule this service imposes (NIST SP 800-63B):
 * forcing a symbol produces `Password1!` and nothing safer. What does help is
 * rejecting the passwords attackers try first, which is what this list is.
 *
 * It is deliberately a local list rather than a call to Have I Been Pwned. A
 * network check has a failure mode — and the only two answers to "the breach
 * API is down" are to block every signup or to wave every password through,
 * both of which are worse than an offline list that always gives the same
 * answer. Wiring HIBP's k-anonymity range API in front of this list is a sound
 * production upgrade; it is not a substitute for it.
 */
const BREACHED = new Set([
  'password', 'password1', 'password123', 'passw0rd', 'p@ssw0rd', 'p@ssword123',
  '123456789', '1234567890', '12345678901', '111111111', '000000000',
  'qwertyuiop', 'qwerty12345', 'letmein123', 'welcome123', 'admin12345',
  'iloveyou123', 'monkey12345', 'football123', 'baseball123', 'dragon12345',
  'sunshine123', 'princess123', 'trustno1234', 'starwars123', 'whatever123',
  'abcd1234567', 'asdfghjkl123', 'zaq12wsx', '1qaz2wsx3edc', 'qazwsxedc123',
]);

function isBreached(password: string): boolean {
  return BREACHED.has(password.toLowerCase().replace(/\s+/g, ''));
}

/**
 * Validates and hashes in one call.
 *
 * Both checks live here so there is no route through which an unvalidated
 * password can become a stored hash.
 */
export async function hashPassword(password: string): Promise<string> {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new ValidationError('password_too_short', {
      userMessage: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
    });
  }
  if (isBreached(password)) {
    throw new ValidationError('password_breached', {
      userMessage: 'That password appears in known breach lists. Please choose another.',
    });
  }
  return argon2.hash(password, ARGON_OPTIONS);
}

/**
 * Verifies a password against a stored hash.
 *
 * Returns false rather than throwing on a malformed hash: the caller answers
 * `invalid_credentials` either way, and a distinguishable error here would tell
 * an attacker which accounts have passwords at all.
 */
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    // No options: the parameters are encoded in the stored hash itself, which is
    // what lets them be raised later without invalidating every existing
    // password.
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/**
 * Burns roughly the same CPU as a real verification, for identifiers that do
 * not exist.
 *
 * Without it, "unknown user" answers in a millisecond and "wrong password"
 * answers in eighty, so the timing alone enumerates the customer list. API.md
 * §5.2 requires the two responses to be identical in body *and* timing.
 */
const DECOY_HASH_PROMISE = argon2.hash('promptly-timing-decoy', ARGON_OPTIONS);

export async function burnVerificationTime(): Promise<void> {
  const decoy = await DECOY_HASH_PROMISE;
  await verifyPassword(decoy, 'not-the-password');
}
