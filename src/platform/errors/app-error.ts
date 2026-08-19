/**
 * One error taxonomy for the whole service.
 *
 * Every class maps onto a code in API.md §1.4 and, through that, onto the
 * frontend's `ErrorKind` in `payments-web/src/core/errors/app-error.ts`. That
 * alignment is why the client's `mapHttpError` needs no special case for us:
 * a 503 `gateway_unavailable` arrives as `gateway_unavailable`, and the client
 * already knows that kind is retryable.
 *
 * `message` is developer-facing and goes to logs. `userMessage` is the only
 * thing that reaches a response body, so it must always be safe to display.
 */
export abstract class AppError extends Error {
  abstract readonly status: number;
  abstract readonly code: string;
  readonly userMessage: string;
  readonly details: unknown;

  constructor(message: string, options?: { userMessage?: string; details?: unknown; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.userMessage = options?.userMessage ?? 'Something went wrong.';
    this.details = options?.details;
    Error.captureStackTrace(this, new.target);
  }
}

export class ValidationError extends AppError {
  readonly status = 400;
  readonly code: string;
  constructor(code = 'validation_failed', options?: { userMessage?: string; details?: unknown }) {
    super(code, { userMessage: options?.userMessage ?? 'Some fields are invalid.', ...options });
    this.code = code;
  }
}

export class UnauthorizedError extends AppError {
  readonly status = 401;
  readonly code: string;
  constructor(code = 'unauthenticated', options?: { userMessage?: string }) {
    super(code, { userMessage: options?.userMessage ?? 'Please sign in to continue.' });
    this.code = code;
  }
}

export class ForbiddenError extends AppError {
  readonly status = 403;
  readonly code: string;
  constructor(code = 'forbidden', options?: { userMessage?: string }) {
    super(code, { userMessage: options?.userMessage ?? 'You do not have access to that.' });
    this.code = code;
  }
}

export class NotFoundError extends AppError {
  readonly status = 404;
  readonly code: string;
  constructor(code = 'not_found', options?: { userMessage?: string }) {
    super(code, { userMessage: options?.userMessage ?? 'We could not find that.' });
    this.code = code;
  }
}

export class ConflictError extends AppError {
  readonly status = 409;
  readonly code: string;
  constructor(code = 'conflict', options?: { userMessage?: string; details?: unknown }) {
    super(code, { userMessage: options?.userMessage ?? 'That conflicts with the current state.', ...options });
    this.code = code;
  }
}

export class GoneError extends AppError {
  readonly status = 410;
  readonly code: string;
  constructor(code = 'gone', options?: { userMessage?: string }) {
    super(code, { userMessage: options?.userMessage ?? 'That is no longer available.' });
    this.code = code;
  }
}

export class UnprocessableError extends AppError {
  readonly status = 422;
  readonly code: string;
  constructor(code = 'unprocessable', options?: { userMessage?: string; details?: unknown }) {
    super(code, { userMessage: options?.userMessage ?? 'That request cannot be completed.', ...options });
    this.code = code;
  }
}

export class RateLimitError extends AppError {
  readonly status = 429;
  readonly code = 'rate_limited';
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super('rate_limited', { userMessage: 'Too many requests. Please wait a moment.' });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The provider said no. Terminal for this attempt; the buyer may try another method. */
export class GatewayDeclinedError extends AppError {
  readonly status = 402;
  readonly code = 'payment_declined';
  constructor(providerCode: string, userMessage = 'Your payment was declined.') {
    super(`payment_declined:${providerCode}`, { userMessage, details: { providerCode } });
  }
}

/** The provider is unreachable or the breaker is open. The client treats this as retryable. */
export class GatewayUnavailableError extends AppError {
  readonly status = 503;
  readonly code = 'gateway_unavailable';
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, {
      userMessage: 'That payment method is not available right now.',
      cause: options?.cause,
    });
  }
}

export class InternalError extends AppError {
  readonly status = 500;
  readonly code = 'internal_error';
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, { userMessage: 'Something went wrong on our side.', cause: options?.cause });
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}
