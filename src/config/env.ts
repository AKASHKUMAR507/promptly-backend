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

/**
 * Boot-time environment contract.
 *
 * Parsed once at module load. A missing or malformed value throws here — at
 * boot, in CI, in the dev server — never silently at checkout time. This mirrors
 * the frontend's own `src/core/config/env.ts` deliberately: both halves of the
 * system fail loudly at the same moment for the same reason.
 */
const EnvSchema = z.object({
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

  COOKIE_DOMAIN: z.string().min(1),
  CORS_ORIGINS: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()))
    .pipe(z.array(z.string().url()).nonempty()),

  GOOGLE_CLIENT_ID: z.string().min(1),

  STRIPE_SECRET_KEY: z.string().startsWith('sk_'),
  STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_'),
  RAZORPAY_KEY_ID: z.string().min(1),
  RAZORPAY_KEY_SECRET: z.string().min(1),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1),
  PAYPAL_CLIENT_ID: z.string().min(1),
  PAYPAL_CLIENT_SECRET: z.string().min(1),
  PAYPAL_WEBHOOK_ID: z.string().min(1),
  PAYPAL_MODE: z.enum(['sandbox', 'live']),
  CASHFREE_APP_ID: z.string().min(1),
  CASHFREE_SECRET_KEY: z.string().min(1),
  CASHFREE_MODE: z.enum(['sandbox', 'production']),

  ENABLED_GATEWAYS: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()))
    .pipe(z.array(z.enum(['stripe', 'razorpay', 'paypal', 'cashfree'])).nonempty()),

  S3_BUCKET_RECEIPTS: z.string().min(1),
  AWS_REGION: z.string().default('ap-south-1'),

  EMAIL_API_KEY: z.string().min(1),
  EMAIL_FROM: z.string().email(),
  SMS_API_KEY: z.string().min(1),
});

export type Env = z.infer<typeof EnvSchema>;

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
