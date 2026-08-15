/**
 * What must never reach a log line.
 *
 * `promptText` is at the top of this list because it is the product itself: a
 * prompt that appears in CloudWatch has left the paywall by a route nobody
 * designed (SRS NFR-4.3). A test asserts that no log emitted while serving the
 * release endpoint contains any fragment of what it released.
 *
 * pino applies these paths at the logger, not at call sites, so the guarantee
 * does not depend on every future developer remembering it.
 */
export const REDACT_PATHS = [
  // The product.
  'promptText',
  '*.promptText',
  '*.*.promptText',
  'prompt_text',
  '*.prompt_text',

  // Credentials.
  'password',
  'passwordHash',
  'password_hash',
  '*.password',
  'req.body.password',
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',

  // Session and verification material.
  'accessToken',
  'refreshToken',
  'idToken',
  'token',
  'tokenHash',
  'code',
  'codeHash',
  '*.accessToken',
  '*.refreshToken',
  '*.idToken',

  // Provider material.
  'client_secret',
  '*.client_secret',
  'payment_session_id',
  '*.payment_session_id',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'PAYPAL_CLIENT_SECRET',
  'CASHFREE_SECRET_KEY',
  'JWT_PRIVATE_KEY',
];

export const REDACTED = '[redacted]';
