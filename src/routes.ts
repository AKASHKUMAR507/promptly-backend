import { Router } from 'express';
import { cartRouter } from '@modules/cart/cart.routes';
import { catalogueRouter } from '@modules/catalogue/catalogue.routes';
import { checkoutRouter } from '@modules/checkout/checkout.routes';
import { libraryRouter } from '@modules/entitlements/library.routes';
import { healthRouter } from '@modules/health/health.routes';
import { authRouter } from '@modules/identity/auth.routes';
import { paymentRouter } from '@modules/payments/payment.routes';
import { receiptRouter } from '@modules/receipts/receipt.routes';

/**
 * The API router.
 *
 * Modules are mounted here and nowhere else, so the route table is one file
 * long and the security sweep can walk it (PROJECT_GUIDE.md §9.3). Webhooks are
 * deliberately absent — they mount before the JSON body parser, in app.ts.
 *
 * `libraryRouter` goes before `catalogueRouter` because it owns
 * `/prompts/:id/full`. Express matches in registration order, and the
 * catalogue's `/prompts/:id` does not match a two-segment path — but the
 * ordering makes the paywall's precedence explicit rather than incidental.
 */
export const apiRouter: Router = Router();

apiRouter.use(healthRouter);
apiRouter.use(authRouter);
apiRouter.use(cartRouter);
apiRouter.use(libraryRouter);
apiRouter.use(catalogueRouter);
apiRouter.use(checkoutRouter);
apiRouter.use(paymentRouter);
apiRouter.use(receiptRouter);
