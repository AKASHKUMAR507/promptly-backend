import { Router } from 'express';
import { z } from 'zod';
import { NotFoundError } from '@platform/errors/app-error';
import { asyncHandler } from '@platform/http/async-handler';
import { authenticate } from '@platform/middleware/authenticate';
import { rateLimit } from '@platform/middleware/rate-limit';
import { validate } from '@platform/middleware/validate';
import { createCheckoutSession } from './checkout.service';
import { toOrderDetailView, toOrderView } from './order.mapper';
import * as orderRepository from './order.repository';

export const checkoutRouter: Router = Router();

const PageQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(60).default(20),
});

/**
 * The login wall.
 *
 * This is the first endpoint in the purchase path that requires an account, and
 * the 401 it returns for a guest is a feature rather than an obstacle: browsing
 * and the cart are open precisely so that this is the only place a buyer is
 * asked to sign in (SRS FR-5.1).
 *
 * It accepts no body. Everything it needs — the lines, the prices, the total —
 * comes from the server's own cart and catalogue.
 */
checkoutRouter.post(
  '/checkout/session',
  authenticate,
  rateLimit({ name: 'checkout-session', key: 'user', points: 20, duration: 60 }),
  asyncHandler(async (req, res) => {
    const session = await createCheckoutSession(req.user?.id as string);
    res.set('Cache-Control', 'private, no-store');
    res.status(201).json(session);
  }),
);

checkoutRouter.get(
  '/orders',
  authenticate,
  validate({ query: PageQuerySchema }),
  asyncHandler(async (req, res) => {
    const { page, pageSize } = req.query as unknown as z.infer<typeof PageQuerySchema>;
    const { rows, totalItems } = await orderRepository.listForUser(
      req.user?.id as string,
      page,
      pageSize,
    );

    const totalPages = Math.ceil(totalItems / pageSize);
    res.set('Cache-Control', 'private, no-store');
    res.json({
      items: rows.map(toOrderView),
      page: { page, pageSize, totalItems, totalPages, hasNext: page < totalPages },
    });
  }),
);

checkoutRouter.get(
  '/orders/:id',
  authenticate,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const order = await orderRepository.detailForUser(
      req.params['id'] as string,
      req.user?.id as string,
    );
    // Another user's order is a 404, never a 403: a 403 would confirm the order
    // exists, which is itself information they are not entitled to.
    if (order === null) throw new NotFoundError('order_not_found');

    res.set('Cache-Control', 'private, no-store');
    res.json(toOrderDetailView(order));
  }),
);
