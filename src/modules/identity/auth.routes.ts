import { Router, type Request, type Response } from 'express';
import { env, isProduction } from '@config/env';
import { UnauthorizedError } from '@platform/errors/app-error';
import { asyncHandler } from '@platform/http/async-handler';
import { authenticate } from '@platform/middleware/authenticate';
import { rateLimit, rateLimitBy } from '@platform/middleware/rate-limit';
import { validate } from '@platform/middleware/validate';
import { readGuestToken } from '@modules/cart/cart-resolver';
import * as authService from './auth.service';
import {
  ForgotPasswordSchema,
  GoogleSchema,
  LoginSchema,
  OtpRequestSchema,
  OtpVerifySchema,
  ResetPasswordSchema,
  SignupSchema,
  type LoginBody,
  type SignupBody,
} from './auth.schemas';
import * as tokenService from './token.service';

export const authRouter: Router = Router();

const REFRESH_COOKIE = 'pm_refresh';

/**
 * Refresh-cookie settings, fixed.
 *
 * `SameSite=Lax` rather than `Strict`: a buyer returning from a Razorpay or
 * PayPal window arrives by a cross-site navigation, and `Strict` would withhold
 * the cookie on exactly that request — the one where they need their session
 * most.
 *
 * `Path=/api/v1/auth` is the narrowest path that still reaches refresh and
 * logout, so the refresh token is not attached to every catalogue request the
 * gallery makes.
 */
const refreshCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: 'lax' as const,
  // Omitted unless configured — see the note on COOKIE_DOMAIN in env.ts.
  ...(env.COOKIE_DOMAIN === undefined ? {} : { domain: env.COOKIE_DOMAIN }),
  path: '/api/v1/auth',
};

function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE, token, {
    ...refreshCookieOptions,
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
  });
}

function readRefreshCookie(req: Request): string | undefined {
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  return cookies?.[REFRESH_COOKIE];
}

function authContext(req: Request): authService.AuthContext {
  return {
    ip: req.ip,
    userAgent: req.header('User-Agent'),
    guestCartToken: readGuestToken(req),
  };
}

/** The refresh token never reaches a response body — only the cookie. */
function respondWithSession(
  res: Response,
  status: number,
  result: authService.AuthResult,
): void {
  setRefreshCookie(res, result.refreshToken);
  res.status(status).json({
    accessToken: result.accessToken,
    expiresIn: result.expiresIn,
    user: result.user,
  });
}

/* ── Account creation ────────────────────────────────────────────────────── */

authRouter.post(
  '/auth/signup',
  rateLimit({ name: 'signup', key: 'ip', points: 5, duration: 3600 }),
  validate({ body: SignupSchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as SignupBody;
    respondWithSession(res, 201, await authService.signup(body, authContext(req)));
  }),
);

authRouter.post(
  '/auth/login',
  // Two limiters: per identifier so an attacker cannot spread a credential-
  // stuffing run across a botnet, and per IP so they cannot spread it across
  // accounts. Either alone leaves the other attack open.
  rateLimitBy({
    name: 'login-id',
    points: 10,
    duration: 900,
    subject: (req) => String((req.body as { identifier?: string } | undefined)?.identifier ?? 'none'),
  }),
  rateLimit({ name: 'login-ip', key: 'ip', points: 30, duration: 900 }),
  validate({ body: LoginSchema }),
  asyncHandler(async (req, res) => {
    const body = req.body as LoginBody;
    respondWithSession(
      res,
      200,
      await authService.login(body.identifier, body.password, authContext(req)),
    );
  }),
);

authRouter.post(
  '/auth/google',
  rateLimit({ name: 'google', key: 'ip', points: 20, duration: 900 }),
  validate({ body: GoogleSchema }),
  asyncHandler(async (req, res) => {
    const { idToken } = req.body as { idToken: string };
    respondWithSession(res, 200, await authService.signInWithGoogle(idToken, authContext(req)));
  }),
);

/* ── Session lifecycle ───────────────────────────────────────────────────── */

/**
 * Rotation. No body schema is applied: the frontend posts `null`, and the
 * credential is the cookie.
 */
authRouter.post(
  '/auth/refresh',
  rateLimit({ name: 'refresh', key: 'ip', points: 60, duration: 60 }),
  asyncHandler(async (req, res) => {
    const presented = readRefreshCookie(req);
    if (presented === undefined) throw new UnauthorizedError('invalid_refresh_token');

    const tokens = await tokenService.rotate(presented, {
      ip: req.ip,
      userAgent: req.header('User-Agent'),
    });

    setRefreshCookie(res, tokens.refreshToken);
    res.json({ accessToken: tokens.accessToken, expiresIn: tokens.expiresIn });
  }),
);

authRouter.post(
  '/auth/logout',
  asyncHandler(async (req, res) => {
    const presented = readRefreshCookie(req);
    // Safe to call without a session: logging out of nothing is what a client
    // clearing its state on an expired token does, and it is not an error.
    if (presented !== undefined) await tokenService.revokeByToken(presented);
    res.clearCookie(REFRESH_COOKIE, refreshCookieOptions);
    res.status(204).end();
  }),
);

authRouter.get(
  '/auth/session',
  authenticate,
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.json({ user: await authService.currentUser(req.user?.id as string) });
  }),
);

/* ── OTP and password reset ──────────────────────────────────────────────── */

authRouter.post(
  '/auth/otp/request',
  rateLimitBy({
    name: 'otp-request',
    points: 3,
    duration: 3600,
    subject: (req) => String((req.body as { phone?: string } | undefined)?.phone ?? 'none'),
  }),
  validate({ body: OtpRequestSchema }),
  asyncHandler(async (req, res) => {
    const { phone } = req.body as { phone: string };
    await authService.requestPhoneOtp(phone);
    // 202 whether or not that number is registered.
    res.status(202).json({ accepted: true });
  }),
);

authRouter.post(
  '/auth/otp/verify',
  rateLimit({ name: 'otp-verify', key: 'ip', points: 20, duration: 900 }),
  validate({ body: OtpVerifySchema }),
  asyncHandler(async (req, res) => {
    const { phone, code } = req.body as { phone: string; code: string };
    await authService.verifyPhoneOtp(phone, code);
    res.json({ verified: true });
  }),
);

authRouter.post(
  '/auth/password/forgot',
  rateLimit({ name: 'password-forgot', key: 'ip', points: 10, duration: 3600 }),
  validate({ body: ForgotPasswordSchema }),
  asyncHandler(async (req, res) => {
    const { identifier } = req.body as { identifier: string };
    await authService.requestPasswordReset(identifier);
    res.status(202).json({ accepted: true });
  }),
);

authRouter.post(
  '/auth/password/reset',
  rateLimit({ name: 'password-reset', key: 'ip', points: 10, duration: 3600 }),
  validate({ body: ResetPasswordSchema }),
  asyncHandler(async (req, res) => {
    const { token, password } = req.body as { token: string; password: string };
    await authService.resetPassword(token, password);
    res.clearCookie(REFRESH_COOKIE, refreshCookieOptions);
    res.json({ reset: true });
  }),
);
