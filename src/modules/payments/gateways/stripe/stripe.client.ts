import Stripe from 'stripe';
import { requireEnv } from '@config/env';

/**
 * Constructed on first use, not at import.
 *
 * `STRIPE_SECRET_KEY` is only mandatory when Stripe is in `ENABLED_GATEWAYS`,
 * and a module-level `new Stripe(env.STRIPE_SECRET_KEY)` would crash the boot of
 * a deployment that has deliberately not enabled it. `requireEnv` throws if we
 * reach here anyway, which would mean a wiring bug in the registry.
 */
let client: Stripe | null = null;

export function stripeClient(): Stripe {
  client ??= new Stripe(requireEnv('STRIPE_SECRET_KEY'), {
    // Pinned. An unpinned client silently follows Stripe's newest version, so a
    // field can change shape between two deploys of code that did not change.
    apiVersion: '2025-02-24.acacia',
    maxNetworkRetries: 0, // idempotency is ours to manage, not the SDK's
    timeout: 15_000,
  });
  return client;
}

/** Test seam — a suite that swaps the key must not keep the old client. */
export function resetStripeClient(): void {
  client = null;
}
