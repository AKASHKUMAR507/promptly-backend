import { env, gatewayConfigured } from '@config/env';
import type { Currency } from '@domain/money';
import type { GatewayId, PaymentMethodType } from '@domain/payment';
import { GatewayUnavailableError } from '@platform/errors/app-error';
import { logger } from '@platform/logging/logger';
import { cashfreeAdapter } from './cashfree/cashfree.adapter';
import type { GatewayPort } from './gateway.port';
import { paypalAdapter } from './paypal/paypal.adapter';
import { razorpayAdapter } from './razorpay/razorpay.adapter';
import { stripeAdapter } from './stripe/stripe.adapter';

/**
 * Every adapter that exists, enabled or not.
 *
 * `Record<GatewayId, GatewayPort>` is exhaustive by type: adding an id to
 * `GatewayIdSchema` without writing its adapter is a compile error, not a
 * runtime surprise on the first payment. Same trick the frontend uses on its
 * own registry.
 */
const ALL: Record<GatewayId, GatewayPort> = {
  stripe: stripeAdapter,
  razorpay: razorpayAdapter,
  paypal: paypalAdapter,
  cashfree: cashfreeAdapter,
};

/**
 * What this deployment will actually route to.
 *
 * `ENABLED_GATEWAYS` decides, and `gatewayConfigured` is a second check that
 * cannot fail here — `env.ts` refuses to boot with an enabled gateway missing
 * its credentials. It stays because being wrong about that is a payment sent to
 * a provider with no key.
 */
const enabled = new Map<GatewayId, GatewayPort>(
  env.ENABLED_GATEWAYS.filter(gatewayConfigured).map((id) => [id, ALL[id]]),
);

logger.info({ gateways: [...enabled.keys()] }, 'payment gateways enabled');

export const gatewayRegistry = {
  /** Throws rather than returning undefined: a missing gateway is not a state to handle downstream. */
  get(id: GatewayId): GatewayPort {
    const gateway = enabled.get(id);
    if (gateway === undefined) {
      throw new GatewayUnavailableError(`gateway_not_enabled:${id}`);
    }
    return gateway;
  },

  has(id: GatewayId): boolean {
    return enabled.has(id);
  },

  list(): GatewayPort[] {
    return [...enabled.values()];
  },

  ids(): GatewayId[] {
    return [...enabled.keys()];
  },
};

export interface RoutableMethod {
  method: PaymentMethodType;
  gateway: GatewayId;
}

/**
 * Which methods can be offered for this currency, and who would handle each.
 *
 * The checkout picker is built from this, so it cannot offer something the
 * server would then refuse. With an INR order PayPal simply has no rows here —
 * absent by capability, not by a special case, exactly as the frontend's own
 * `routableMethods` already behaves.
 *
 * Order matters: the first enabled gateway that supports a method wins it, so
 * `ENABLED_GATEWAYS` doubles as the routing preference.
 */
export function routableMethods(currency: Currency): RoutableMethod[] {
  const ALL_METHODS: PaymentMethodType[] = [
    'card',
    'upi',
    'netbanking',
    'wallet',
    'paypal_account',
    'bank_transfer',
  ];

  return ALL_METHODS.flatMap((method) => {
    const gateway = gatewayRegistry.list().find((candidate) => candidate.supports({ method, currency }));
    return gateway === undefined ? [] : [{ method, gateway: gateway.id }];
  });
}

/** Which gateway will take this method, or nobody. */
export function resolveGateway(
  method: PaymentMethodType,
  currency: Currency,
): GatewayPort | undefined {
  return gatewayRegistry.list().find((gateway) => gateway.supports({ method, currency }));
}
