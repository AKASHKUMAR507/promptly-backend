import { generateKeyPairSync } from 'node:crypto';

/**
 * Test bootstrap.
 *
 * Environment is populated before any module imports `@config/env`, which parses
 * at load and throws on a missing value. Tests needing a real database override
 * DATABASE_URL from their own setup.
 */

// A throwaway keypair, generated once per run. Never a real key, never a fixture
// committed to the repository.
const testKeys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '8080',
  API_BASE_PATH: '/api/v1',

  DATABASE_URL: 'postgresql://promptly:promptly@localhost:5433/promptly_test?schema=public',
  REDIS_URL: 'redis://localhost:6379',

  JWT_PRIVATE_KEY: testKeys.privateKey,
  JWT_PUBLIC_KEY: testKeys.publicKey,
  JWT_ISSUER: 'promptly',
  JWT_AUDIENCE: 'promptly-web',
  ACCESS_TOKEN_TTL_SECONDS: '900',
  REFRESH_TOKEN_TTL_DAYS: '30',

  COOKIE_DOMAIN: 'localhost',
  CORS_ORIGINS: 'http://localhost:5173',
  GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com',

  STRIPE_SECRET_KEY: 'sk_test_dummy',
  STRIPE_WEBHOOK_SECRET: 'whsec_dummy',
  RAZORPAY_KEY_ID: 'rzp_test_dummy',
  RAZORPAY_KEY_SECRET: 'dummy',
  RAZORPAY_WEBHOOK_SECRET: 'dummy',
  PAYPAL_CLIENT_ID: 'dummy',
  PAYPAL_CLIENT_SECRET: 'dummy',
  PAYPAL_WEBHOOK_ID: 'dummy',
  PAYPAL_MODE: 'sandbox',
  CASHFREE_APP_ID: 'dummy',
  CASHFREE_SECRET_KEY: 'dummy',
  CASHFREE_MODE: 'sandbox',
  ENABLED_GATEWAYS: 'stripe,razorpay,cashfree',

  S3_BUCKET_RECEIPTS: 'promptly-receipts-test',
  AWS_REGION: 'ap-south-1',
  EMAIL_API_KEY: 'dummy',
  EMAIL_FROM: 'receipts@promptly.test',
  SMS_API_KEY: 'dummy',
};

for (const [key, value] of Object.entries(defaults)) {
  process.env[key] ??= value;
}

// Migrations need a session connection; locally it is the same instance.
process.env['DIRECT_URL'] ??= process.env['DATABASE_URL'];
