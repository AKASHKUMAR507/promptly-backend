import { ConflictError, UnauthorizedError, ValidationError } from '@platform/errors/app-error';
import { withTransaction , isUniqueViolation } from '@platform/db/transaction';
import { logger } from '@platform/logging/logger';
import { mergeGuestCart } from '@modules/cart/cart-merge';
import { verifyGoogleIdToken } from './google.client';
import * as otpService from './otp.service';
import { burnVerificationTime, hashPassword, verifyPassword } from './password.service';
import * as sessionRepository from './session.repository';
import { issueSession, type IssuedTokens, type SessionContext } from './token.service';
import * as userRepository from './user.repository';
import { toUserView, type UserView } from './user.mapper';

export interface AuthContext extends SessionContext {
  guestCartToken: string | undefined;
}

export interface AuthResult extends IssuedTokens {
  user: UserView;
}

async function completeSignIn(
  user: userRepository.User,
  ctx: AuthContext,
): Promise<AuthResult> {
  const tokens = await issueSession(user, ctx);
  // Never allowed to fail the login — see cart-merge.ts.
  await mergeGuestCart(user.id, ctx.guestCartToken);
  return { ...tokens, user: toUserView(user) };
}

/* ── Signup ──────────────────────────────────────────────────────────────── */

export interface SignupInput {
  name: string;
  /** Explicitly `| undefined`: `exactOptionalPropertyTypes` distinguishes an
   *  absent key from a present-but-undefined one, and a parsed request body
   *  produces the latter. */
  email?: string | undefined;
  phone?: string | undefined;
  password: string;
}

/**
 * Creates an account from an email or phone plus a password.
 *
 * One of exactly two account-creation paths in the product (BRL-12); the other
 * is Google. There is no magic link, no second provider, and no way to reach a
 * User row that this function or `signInWithGoogle` did not create.
 */
export async function signup(input: SignupInput, ctx: AuthContext): Promise<AuthResult> {
  const passwordHash = await hashPassword(input.password);

  // Checked before the insert for a clear error, and again by the unique
  // constraint below — the gap between the two is a race, and the database is
  // the half of that pair that cannot be raced.
  if (input.email !== undefined && (await userRepository.byEmail(input.email)) !== null) {
    throw new ConflictError('email_taken', { userMessage: 'That email is already registered.' });
  }
  if (input.phone !== undefined && (await userRepository.byPhone(input.phone)) !== null) {
    throw new ConflictError('phone_taken', {
      userMessage: 'That phone number is already registered.',
    });
  }

  const user = await userRepository
    .create({
      name: input.name,
      ...(input.email === undefined ? {} : { email: input.email }),
      ...(input.phone === undefined ? {} : { phone: input.phone }),
      passwordHash,
      provider: 'PASSWORD',
      // The identity row for a password account points at nothing external, so
      // it carries the address that was proved instead.
      providerAccountId: (input.email ?? input.phone) as string,
    })
    .catch((cause: unknown) => {
      if (isUniqueViolation(cause)) {
        throw new ConflictError('email_taken', {
          userMessage: 'That email or phone is already registered.',
        });
      }
      throw cause;
    });

  return completeSignIn(user, ctx);
}

/* ── Login ───────────────────────────────────────────────────────────────── */

/**
 * Email-or-phone plus password.
 *
 * Every failure answers `invalid_credentials`, and the unknown-identifier path
 * burns the same argon2 time a real verification would. Identical bodies with
 * distinguishable timings is not a uniform response — it is a slower way to
 * enumerate the customer list.
 */
export async function login(
  identifier: string,
  password: string,
  ctx: AuthContext,
): Promise<AuthResult> {
  const user = await userRepository.byIdentifier(identifier);

  if (user === null || user.passwordHash === null) {
    await burnVerificationTime();
    throw new UnauthorizedError('invalid_credentials', {
      userMessage: 'That email or password is not right.',
    });
  }

  const ok = await verifyPassword(user.passwordHash, password);
  if (!ok) {
    throw new UnauthorizedError('invalid_credentials', {
      userMessage: 'That email or password is not right.',
    });
  }

  if (user.status !== 'ACTIVE') {
    throw new UnauthorizedError('account_suspended', {
      userMessage: 'This account is not active. Please contact support.',
    });
  }

  return completeSignIn(user, ctx);
}

/* ── Google ──────────────────────────────────────────────────────────────── */

/**
 * Google sign-in, linking rather than duplicating.
 *
 * A Google account whose verified email already has a password account attaches
 * a second AuthIdentity to that same User (SRS FR-4.10). Creating a second User
 * instead would split a buyer's library in half — they would sign in the other
 * way one day and find their purchases gone, which is the one failure this
 * product cannot recover from.
 */
export async function signInWithGoogle(idToken: string, ctx: AuthContext): Promise<AuthResult> {
  const profile = await verifyGoogleIdToken(idToken);

  const user = await withTransaction(async (tx) => {
    const linked = await userRepository.userByGoogleSub(tx, profile.sub);
    if (linked !== null) return linked;

    const byEmail = await tx.user.findUnique({ where: { email: profile.email } });
    if (byEmail !== null) {
      // Same person, second proof of identity. Attach it.
      await userRepository.linkGoogleIdentity(tx, byEmail.id, profile.sub);
      return byEmail;
    }

    return tx.user.create({
      data: {
        name: profile.name,
        email: profile.email,
        ...(profile.picture === undefined ? {} : { avatarUrl: profile.picture }),
        // Google verified it; asking the buyer to verify it again would be
        // asking them to prove something we have already been told.
        emailVerifiedAt: new Date(),
        identities: { create: { provider: 'GOOGLE', providerAccountId: profile.sub } },
      },
    });
  });

  if (user.status !== 'ACTIVE') {
    throw new UnauthorizedError('account_suspended', {
      userMessage: 'This account is not active. Please contact support.',
    });
  }

  return completeSignIn(user, ctx);
}

/* ── Session ─────────────────────────────────────────────────────────────── */

export async function currentUser(userId: string): Promise<UserView> {
  const user = await userRepository.byId(userId);
  if (user === null) throw new UnauthorizedError('unauthenticated');
  return toUserView(user);
}

/* ── OTP and password reset ──────────────────────────────────────────────── */

export function requestPhoneOtp(phone: string): Promise<void> {
  return otpService.requestPhoneOtp(phone);
}

export async function verifyPhoneOtp(phone: string, code: string): Promise<void> {
  await otpService.verifyPhoneOtp(phone, code);
  const user = await userRepository.byPhone(phone);
  if (user !== null) await userRepository.markPhoneVerified(user.id);
}

/**
 * Starts a password reset.
 *
 * Returns nothing and throws nothing when the identifier is unknown. The route
 * answers `202` either way — "no account with that email" is exactly the fact
 * an attacker with a list of addresses is trying to establish.
 */
export async function requestPasswordReset(identifier: string): Promise<void> {
  const user = await userRepository.byIdentifier(identifier);
  if (user === null) {
    logger.info('password reset requested for unknown identifier');
    return;
  }

  await otpService.issuePasswordResetToken(identifier, {
    ...(user.email === null ? {} : { email: user.email }),
    ...(user.phone === null ? {} : { phone: user.phone }),
  });
}

/**
 * Completes a password reset.
 *
 * Every session dies on success. A reset is the action someone takes when they
 * believe their account is compromised, and leaving the attacker's refresh
 * token alive would make it the one action that does not help.
 */
export async function resetPassword(token: string, password: string): Promise<void> {
  const identifier = await otpService.consumePasswordResetToken(token);
  const user = await userRepository.byIdentifier(identifier);
  if (user === null) throw new ValidationError('reset_token_invalid');

  const passwordHash = await hashPassword(password);
  await userRepository.setPasswordHash(user.id, passwordHash);

  const revoked = await sessionRepository.revokeAllForUser(user.id);
  logger.info({ userId: user.id, revoked }, 'password reset; all sessions revoked');
}
