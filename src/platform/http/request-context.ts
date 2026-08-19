import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request ambient context.
 *
 * Carried in AsyncLocalStorage rather than threaded through every signature, so
 * a repository five layers down can put the request id on a log line without
 * every intermediate function having to accept and forward it.
 *
 * It holds identifiers only. Nothing here is used for authorisation — a service
 * that needs to know who is calling takes the user id as an argument, so the
 * dependency is visible in its signature and testable without a request.
 */
export interface RequestContext {
  requestId: string;
  /** Explicitly `| undefined` rather than optional: `exactOptionalPropertyTypes`
   *  distinguishes an absent key from a present-but-undefined one, and these are
   *  always present and sometimes unknown. */
  userId: string | undefined;
  ip: string | undefined;
  userAgent: string | undefined;
  guestCartToken: string | undefined;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const requestContext = {
  run<T>(context: RequestContext, fn: () => T): T {
    return storage.run(context, fn);
  },

  get(): RequestContext | undefined {
    return storage.getStore();
  },

  requestId(): string {
    return storage.getStore()?.requestId ?? 'no-request-context';
  },

  /** Set once authentication has resolved, so later log lines carry the user. */
  setUserId(userId: string): void {
    const store = storage.getStore();
    if (store) store.userId = userId;
  },
};
