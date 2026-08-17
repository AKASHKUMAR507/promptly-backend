import { GatewayDeclinedError, GatewayUnavailableError } from '@platform/errors/app-error';
import { logger } from '@platform/logging/logger';

/** Fifteen seconds. Past that a buyer has already reloaded the page. */
const PROVIDER_TIMEOUT_MS = 15_000;

/**
 * A circuit breaker, one per provider.
 *
 * When a provider is down, the useful behaviour is to stop asking. Every
 * request that waits fifteen seconds for a timeout is a request holding a
 * connection, and enough of them exhaust the pool and take the catalogue down
 * with the payment path. Opening the breaker converts a slow failure into a
 * fast `gateway_unavailable` — which the frontend already classifies as
 * retryable, so the buyer is offered another method instead of a spinner.
 */
const FAILURE_THRESHOLD = 5;
const OPEN_DURATION_MS = 30_000;

interface BreakerState {
  failures: number;
  openedAt: number | null;
}

const breakers = new Map<string, BreakerState>();

function breakerFor(provider: string): BreakerState {
  let state = breakers.get(provider);
  if (state === undefined) {
    state = { failures: 0, openedAt: null };
    breakers.set(provider, state);
  }
  return state;
}

function assertClosed(provider: string): void {
  const state = breakerFor(provider);
  if (state.openedAt === null) return;

  if (Date.now() - state.openedAt > OPEN_DURATION_MS) {
    // Half-open: let one request through and judge the provider by it.
    state.openedAt = null;
    state.failures = FAILURE_THRESHOLD - 1;
    return;
  }
  throw new GatewayUnavailableError(`circuit_open:${provider}`);
}

function recordSuccess(provider: string): void {
  const state = breakerFor(provider);
  state.failures = 0;
  state.openedAt = null;
}

function recordFailure(provider: string): void {
  const state = breakerFor(provider);
  state.failures += 1;
  if (state.failures >= FAILURE_THRESHOLD && state.openedAt === null) {
    state.openedAt = Date.now();
    logger.error({ provider }, 'provider circuit opened');
  }
}

/** Test seam: a suite that trips a breaker must not leak it into the next file. */
export function resetCircuitBreakers(): void {
  breakers.clear();
}

/**
 * Runs a provider call under a timeout and a breaker.
 *
 * Transport failures become `gateway_unavailable` (503, retryable). A provider
 * that answered and said no is a different thing entirely and must not trip the
 * breaker — a declined card is the provider working correctly — so
 * `GatewayDeclinedError` passes through untouched.
 */
export async function callProvider<T>(provider: string, fn: () => Promise<T>): Promise<T> {
  assertClosed(provider);
  try {
    const result = await fn();
    recordSuccess(provider);
    return result;
  } catch (cause) {
    if (cause instanceof GatewayDeclinedError) {
      recordSuccess(provider);
      throw cause;
    }
    recordFailure(provider);
    if (cause instanceof GatewayUnavailableError) throw cause;
    logger.error({ provider, err: cause }, 'provider call failed');
    throw new GatewayUnavailableError(`provider_call_failed:${provider}`, { cause });
  }
}

export interface ProviderRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

/**
 * One JSON request to a provider.
 *
 * Every call is bounded by `AbortSignal.timeout`. A payment provider without a
 * timeout is a hung request holding a database connection for as long as the
 * TCP stack allows.
 */
export async function providerFetch(
  provider: string,
  request: ProviderRequest,
): Promise<unknown> {
  return callProvider(provider, async () => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: {
        Accept: 'application/json',
        ...(request.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...request.headers,
      },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });

    const text = await response.text();
    const payload: unknown = text === '' ? {} : JSON.parse(text);

    if (!response.ok) {
      // 4xx from a provider is a decision, not an outage. Surfacing it as a
      // decline keeps the breaker closed and tells the buyer something useful.
      if (response.status >= 400 && response.status < 500) {
        const detail = describeProviderError(payload);
        throw new GatewayDeclinedError(detail.code, detail.message);
      }
      throw new GatewayUnavailableError(`provider_${String(response.status)}:${provider}`);
    }

    return payload;
  });
}

/**
 * Best-effort extraction of a provider's own error code.
 *
 * Providers disagree about where they put it. What is returned to the buyer is
 * the message; the code goes into `details.providerCode` so support can match
 * it against the provider's dashboard.
 */
function describeProviderError(payload: unknown): { code: string; message: string } {
  if (payload === null || typeof payload !== 'object') {
    return { code: 'provider_error', message: 'Your payment could not be completed.' };
  }
  const body = payload as Record<string, unknown>;
  const nested = (body['error'] ?? body) as Record<string, unknown>;

  const code =
    typeof nested['code'] === 'string'
      ? nested['code']
      : typeof body['type'] === 'string'
        ? body['type']
        : 'provider_error';
  const message =
    typeof nested['description'] === 'string'
      ? nested['description']
      : typeof nested['message'] === 'string'
        ? nested['message']
        : 'Your payment could not be completed.';

  return { code, message };
}
