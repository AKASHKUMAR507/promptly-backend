import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * Local development reads `.env`; deployed environments are given their
 * variables by ECS from Secrets Manager and have no file to read. Loading is
 * therefore best-effort and never overrides something already set — a real
 * environment variable always wins over a stale file.
 */
function loadDotEnv(): void {
  if (process.env['NODE_ENV'] === 'production') return;
  const path = resolve(process.cwd(), '.env');
  if (!existsSync(path)) return;
  process.loadEnvFile(path);
}

loadDotEnv();

const GATEWAY_IDS = ['stripe', 'razorpay', 'paypal', 'cashfree'] as const;
export type EnvGatewayId = (typeof GATEWAY_IDS)[number];

/**
 * Boot-time environment contract.
 *
 * Parsed once at module load. A missing or malformed value throws here — at
 * boot, in CI, in the dev server — never silently at checkout time. This mirrors
 * the frontend's own `src/core/config/env.ts` deliberately: both halves of the
 * system fail loudly at the same moment for the same reason.
 *
 * ## Why the provider keys are optional here
 *
 * They are optional in the *schema* and mandatory in the *refinement* below,
 * conditioned on `ENABLED_GATEWAYS`. Requiring all twelve provider variables
 * unconditionally would mean a developer holding only Stripe credentials could
 * not boot the service at all, which pushes everyone towards pasting
 * placeholder values — and a placeholder that parses is more dangerous than a
 * variable that is absent, because it fails at the provider call instead of at
 * boot.
 *
 * The rule this encodes: **a gateway you have enabled must be fully configured;
 * a gateway you have not enabled needs nothing.** Adopting a new provider is
 * therefore its keys in `.env`, its id in `ENABLED_GATEWAYS`, and a restart.
 * Enabling none of them is allowed, and is what a free-only catalogue runs as.
 */
const BaseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']),
  PORT: z.coerce.number().int().positive().default(8080),
  API_BASE_PATH: z.string().default('/api/v1'),

  /** Neon's POOLED endpoint in deployed environments. Used at runtime. */
  DATABASE_URL: z.string().url(),
  /** Neon's DIRECT endpoint. Migrations only — PgBouncer cannot serve them. */
  DIRECT_URL: z.string().url(),
  REDIS_URL: z.string().url(),

  JWT_PRIVATE_KEY: z.string().min(1),
  JWT_PUBLIC_KEY: z.string().min(1),
  JWT_ISSUER: z.string().default('promptly'),
  JWT_AUDIENCE: z.string().default('promptly-web'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),

  /**
   * Only set this when the API and the app live on different subdomains of one
   * registrable domain — `api.promptly.app` serving `app.promptly.app`.
   *
   * Leave it unset otherwise. A cookie with no `Domain` attribute is scoped to
   * the exact host that set it, which is both the narrower and the correct
   * default; setting it to `localhost` actively breaks development, because a
   * browser or test client talking to `127.0.0.1` discards a cookie scoped to a
   * host it is not on, and the session silently never arrives.
   */
  COOKIE_DOMAIN: z.string().min(1).optional(),
  CORS_ORIGINS: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()))
    .pipe(z.array(z.string().url()).nonempty()),

  /** Absent disables `POST /auth/google`; email/password signup is unaffected. */
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),

  STRIPE_SECRET_KEY: z.string().startsWith('sk_').optional(),
  STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_').optional(),
  RAZORPAY_KEY_ID: z.string().min(1).optional(),
  RAZORPAY_KEY_SECRET: z.string().min(1).optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1).optional(),
  PAYPAL_CLIENT_ID: z.string().min(1).optional(),
  PAYPAL_CLIENT_SECRET: z.string().min(1).optional(),
  PAYPAL_WEBHOOK_ID: z.string().min(1).optional(),
  PAYPAL_MODE: z.enum(['sandbox', 'live']).default('sandbox'),
  CASHFREE_APP_ID: z.string().min(1).optional(),
  CASHFREE_SECRET_KEY: z.string().min(1).optional(),
  CASHFREE_MODE: z.enum(['sandbox', 'production']).default('sandbox'),

  /**
   * Which gateways this deployment routes to, in preference order.
   *
   * **May be empty**, and an empty value is a real configuration rather than a
   * mistake: a catalogue that is entirely `FREE` sells nothing, so it needs no
   * payment provider and should not be held hostage to a key it will never
   * use. The alternative — pasting a placeholder Stripe key to satisfy a
   * non-empty check — is worse than the absence, because it moves the failure
   * from boot time to the first real charge.
   *
   * Nothing downstream has to handle the empty case specially: the registry is
   * a map that ends up with no entries, `routableMethods` offers nothing, and
   * an attempt to pay for a paid prompt fails loudly with
   * `GatewayUnavailableError` instead of silently half-working.
   */
  ENABLED_GATEWAYS: z
    .string()
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== ''),
    )
    .pipe(z.array(z.enum(GATEWAY_IDS))),

  /**
   * Absent disables receipt archiving. Receipts are still issued and their PDFs
   * still served — `GET /receipts/:number/pdf` renders from the receipt record,
   * which is the authoritative source either way. S3 buys durability and a
   * seven-year retention story, not correctness.
   */
  S3_BUCKET_RECEIPTS: z.string().min(1).optional(),
  AWS_REGION: z.string().default('ap-south-1'),

  /** Absent disables outbound email; the receipt remains available in-app. */
  EMAIL_API_KEY: z.string().min(1).optional(),
  EMAIL_FROM: z.string().email().default('receipts@promptly.local'),
  /** Absent disables SMS OTP; email/password signup is unaffected. */
  SMS_API_KEY: z.string().min(1).optional(),
});

type BaseEnv = z.infer<typeof BaseEnvSchema>;

/**
 * Which variables each gateway cannot run without.
 *
 * A `Record<EnvGatewayId, …>` so adding a gateway id without declaring its
 * credentials is a compile error, in the same spirit as the gateway registry.
 */
const GATEWAY_REQUIREMENTS: Record<EnvGatewayId, readonly (keyof BaseEnv)[]> = {
  stripe: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
  razorpay: ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'],
  paypal: ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_WEBHOOK_ID'],
  cashfree: ['CASHFREE_APP_ID', 'CASHFREE_SECRET_KEY'],
};

const EnvSchema = BaseEnvSchema.superRefine((value, ctx) => {
  for (const gateway of value.ENABLED_GATEWAYS) {
    for (const variable of GATEWAY_REQUIREMENTS[gateway]) {
      if (value[variable] === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [variable],
          message: `Required because ENABLED_GATEWAYS includes "${gateway}". Set it, or remove "${gateway}" from ENABLED_GATEWAYS.`,
        });
      }
    }
  }
});

export type Env = BaseEnv;

function parseEnv(): Env {
  const result = EnvSchema.safeParse(process.env);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  const parsed = result.data;

  // PEM keys survive .env as literal "\n" sequences. Restore them here rather
  // than at every signing call site, where forgetting once is a runtime failure
  // that only shows up when someone tries to log in.
  return {
    ...parsed,
    JWT_PRIVATE_KEY: parsed.JWT_PRIVATE_KEY.replace(/\\n/g, '\n'),
    JWT_PUBLIC_KEY: parsed.JWT_PUBLIC_KEY.replace(/\\n/g, '\n'),
  };
}

export const env = parseEnv();

export const isProduction = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';

/**
 * Optional capabilities, resolved once.
 *
 * Read these rather than testing an environment variable for `undefined` at a
 * call site: the question "is Google sign-in available" should have exactly one
 * answer in the codebase, and `GET /health/features` reports this same object.
 */
export const features = {
  googleSignIn: env.GOOGLE_CLIENT_ID !== undefined,
  receiptArchive: env.S3_BUCKET_RECEIPTS !== undefined,
  email: env.EMAIL_API_KEY !== undefined,
  sms: env.SMS_API_KEY !== undefined,
} as const;

/**
 * True when every credential this gateway needs is present.
 *
 * `env.ts` already refuses to boot with an enabled gateway missing its keys, so
 * this can only be false for a gateway nobody enabled. The registry checks it
 * anyway: being wrong about this means a payment request sent to a provider
 * with no credential, and the cost of the second check is one array scan at
 * startup.
 */
export function gatewayConfigured(gateway: EnvGatewayId): boolean {
  return GATEWAY_REQUIREMENTS[gateway].every((variable) => env[variable] !== undefined);
}

/**
 * Reads a variable the schema types as optional but the caller has already
 * established is present — because its gateway is enabled, and enabling it is
 * what made the variable mandatory.
 *
 * Throwing rather than defaulting is the point: an adapter that reaches here
 * without its credential has a wiring bug, and a silent empty string would send
 * an unauthenticated request to a payment provider.
 */
export function requireEnv(variable: keyof BaseEnv): string {
  const value = env[variable];
  if (typeof value !== 'string' || value === '') {
    throw new Error(`${String(variable)} is not configured`);
  }
  return value;
}
