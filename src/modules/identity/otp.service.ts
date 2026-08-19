import { randomInt } from 'node:crypto';
import { UnauthorizedError, ValidationError } from '@platform/errors/app-error';
import { randomToken, sha256 } from '@platform/crypto/hash';
import { logger } from '@platform/logging/logger';
import { sendEmail, sendSms } from '@modules/notifications/notification.service';
import * as otpRepository from './otp.repository';
import type { OtpPurpose } from './otp.repository';

const OTP_TTL_MINUTES = 10;
const RESET_TTL_MINUTES = 30;
const MAX_ATTEMPTS = 5;

/** `randomInt` rather than `Math.random`: this is a credential, not a dice roll. */
function sixDigitCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

function minutesFromNow(minutes: number): Date {
  return new Date(Date.now() + minutes * 60_000);
}

/**
 * Issues a phone verification code.
 *
 * The caller always answers `202` regardless of what happens in here — whether
 * the number is registered is not something an unauthenticated caller gets to
 * learn by watching status codes.
 */
export async function requestPhoneOtp(phone: string): Promise<void> {
  await otpRepository.invalidateOutstanding(phone, 'PHONE_VERIFY');

  const code = sixDigitCode();
  await otpRepository.create({
    identifier: phone,
    // Hashed, like every other credential. A support engineer reading the
    // table must not be able to sign in as a customer.
    codeHash: sha256(code),
    purpose: 'PHONE_VERIFY',
    expiresAt: minutesFromNow(OTP_TTL_MINUTES),
  });

  await sendSms(phone, `${code} is your Promptly verification code. It expires in ${OTP_TTL_MINUTES} minutes.`);
}

/**
 * Verifies a phone code.
 *
 * Attempts are counted on the challenge rather than on the caller, so an
 * attacker cannot reset the budget by changing IP. Five wrong guesses burn the
 * code: at six digits, an unbounded guess budget is a four-minute attack.
 */
export async function verifyPhoneOtp(phone: string, code: string): Promise<void> {
  const challenge = await otpRepository.findLive(phone, 'PHONE_VERIFY');
  if (challenge === null) throw new UnauthorizedError('otp_invalid');

  if (challenge.attempts >= MAX_ATTEMPTS) throw new UnauthorizedError('otp_attempts_exceeded');

  if (challenge.codeHash !== sha256(code)) {
    const attempts = await otpRepository.recordAttempt(challenge.id);
    logger.info({ purpose: 'PHONE_VERIFY', attempts }, 'otp verification failed');
    throw new UnauthorizedError('otp_invalid');
  }

  const consumed = await otpRepository.consume(challenge.id);
  if (!consumed) throw new UnauthorizedError('otp_invalid');
}

/**
 * Issues a password-reset token.
 *
 * The token is a 256-bit opaque string rather than a six-digit code: it travels
 * in a link, has thirty minutes to live, and there is no reason to make it
 * guessable.
 *
 * Returns the token so a caller under test can complete the flow. The route
 * never puts it in a response body.
 */
export async function issuePasswordResetToken(
  identifier: string,
  destination: { email?: string; phone?: string },
): Promise<string> {
  await otpRepository.invalidateOutstanding(identifier, 'PASSWORD_RESET');

  const token = randomToken(32);
  await otpRepository.create({
    identifier,
    codeHash: sha256(token),
    purpose: 'PASSWORD_RESET',
    expiresAt: minutesFromNow(RESET_TTL_MINUTES),
  });

  const message = `Reset your Promptly password with this code: ${token}. It expires in ${RESET_TTL_MINUTES} minutes.`;
  if (destination.email !== undefined) {
    await sendEmail({ to: destination.email, subject: 'Reset your Promptly password', text: message });
  } else if (destination.phone !== undefined) {
    await sendSms(destination.phone, message);
  }

  return token;
}

/**
 * Spends a reset token and reports whose account it belongs to.
 *
 * The identifier comes back from the stored challenge rather than from the
 * request, so a caller cannot present a valid token for their own account
 * alongside somebody else's email and have the password set on that one.
 */
export async function consumePasswordResetToken(token: string): Promise<string> {
  const challenge = await otpRepository.findLiveByHash(sha256(token), 'PASSWORD_RESET');
  if (challenge === null) throw new ValidationError('reset_token_invalid');

  const consumed = await otpRepository.consume(challenge.id);
  if (!consumed) throw new ValidationError('reset_token_invalid');

  return challenge.identifier;
}

export type { OtpPurpose };
