import { z } from 'zod';
import { PASSWORD_MIN_LENGTH } from './password.service';

/** E.164. The only phone format this service stores, so there is one way to look one up. */
const PhoneSchema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{7,14}$/, 'Phone must be in E.164 format, e.g. +919876543210');

const PasswordSchema = z.string().min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters.`);

export const SignupSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().email().optional(),
    phone: PhoneSchema.optional(),
    password: PasswordSchema,
  })
  .refine((v) => v.email !== undefined || v.phone !== undefined, {
    message: 'Provide an email address or a phone number.',
    path: ['email'],
  });
export type SignupBody = z.infer<typeof SignupSchema>;

export const LoginSchema = z.object({
  /** Email or phone. The endpoint does not make the buyer declare which. */
  identifier: z.string().trim().min(3).max(160),
  password: z.string().min(1),
});
export type LoginBody = z.infer<typeof LoginSchema>;

export const GoogleSchema = z.object({ idToken: z.string().min(1) });

/**
 * Refresh takes no body.
 *
 * The frontend's HTTP interceptor posts `null`, which Express's JSON parser
 * turns into `{}`. Both must parse, or every token refresh in the product 400s
 * (API.md §5.4) — the refresh token is in the cookie, not the body.
 */
export const RefreshSchema = z
  .union([z.object({}).passthrough(), z.null(), z.undefined()])
  .transform(() => ({}));

export const OtpRequestSchema = z.object({ phone: PhoneSchema });
export const OtpVerifySchema = z.object({
  phone: PhoneSchema,
  code: z.string().regex(/^\d{6}$/, 'The code is six digits.'),
});

export const ForgotPasswordSchema = z.object({ identifier: z.string().trim().min(3).max(160) });
export const ResetPasswordSchema = z.object({
  token: z.string().min(1),
  password: PasswordSchema,
});
