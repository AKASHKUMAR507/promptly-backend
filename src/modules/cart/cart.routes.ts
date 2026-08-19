import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '@platform/http/async-handler';
import { optionalAuth } from '@platform/middleware/authenticate';
import { rateLimit } from '@platform/middleware/rate-limit';
import { validate } from '@platform/middleware/validate';
import { emptyCartView, resolveCart } from './cart-resolver';
import * as cartService from './cart.service';

export const cartRouter: Router = Router();

const AddItemSchema = z.object({ promptId: z.string().uuid() });
const PromptIdParamSchema = z.object({ promptId: z.string().uuid() });

const writeLimit = rateLimit({ name: 'cart-write', key: 'ip', points: 60, duration: 60 });

/**
 * Every cart route is `optionalAuth`, not `authenticate`.
 *
 * The cart is the last surface before the login wall, and the wall stands at
 * `POST /checkout/session`. Moving it earlier — to the moment someone adds
 * their first prompt — is the single largest source of checkout abandonment
 * there is (BRS §, SRS FR-3.1).
 */
cartRouter.get(
  '/cart',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const cart = await resolveCart(req, res, { create: false });
    res.set('Cache-Control', 'private, no-store');
    res.json(cart === null ? emptyCartView() : cartService.toCartView(cart));
  }),
);

cartRouter.post(
  '/cart/items',
  writeLimit,
  optionalAuth,
  validate({ body: AddItemSchema }),
  asyncHandler(async (req, res) => {
    const cart = await resolveCart(req, res, { create: true });
    if (cart === null) throw new Error('resolveCart returned null with create: true');

    const { promptId } = req.body as z.infer<typeof AddItemSchema>;
    const view = await cartService.addItem(cart.id, promptId, req.user?.id);

    res.set('Cache-Control', 'private, no-store');
    res.json(view);
  }),
);

cartRouter.delete(
  '/cart/items/:promptId',
  optionalAuth,
  validate({ params: PromptIdParamSchema }),
  asyncHandler(async (req, res) => {
    const cart = await resolveCart(req, res, { create: false });
    if (cart === null) {
      res.json(emptyCartView());
      return;
    }
    // Removing a line that is not there is a 200, not a 404: the caller asked
    // for a cart without that prompt and that is what they now have.
    res.json(await cartService.removeItem(cart.id, req.params['promptId'] as string));
  }),
);

cartRouter.delete(
  '/cart',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const cart = await resolveCart(req, res, { create: false });
    if (cart === null) {
      res.json(emptyCartView());
      return;
    }
    res.json(await cartService.clearCart(cart.id));
  }),
);
