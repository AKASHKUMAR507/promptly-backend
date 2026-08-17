import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Hex sha256. Used for refresh tokens, OTP codes and idempotency request bodies. */
export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

/** URL-safe random token. `bytes` is entropy, not output length. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * Constant-time comparison of two hex digests.
 *
 * Signature verification and token lookup both compare secrets. `a === b`
 * returns as soon as it finds a differing byte, which leaks the length of the
 * matching prefix to anyone able to time the response.
 */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Deterministic JSON, for hashing a request body.
 *
 * `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }` are the same request and must produce
 * the same hash, or a client that serialises its object in a different order
 * would see `idempotency_key_reuse` on a legitimate retry.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value === null || typeof value !== 'object') return value;

  const source = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(source).sort()) {
    sorted[key] = sortDeep(source[key]);
  }
  return sorted;
}
