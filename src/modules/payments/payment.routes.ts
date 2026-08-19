import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { GatewayIdSchema, PaymentRequestSchema, type GatewayId, type PaymentRequest } from '@domain/payment';
import { asyncHandler } from '@platform/http/async-handler';
import { authenticate } from '@platform/middleware/authenticate';
import { idempotent } from '@platform/middleware/idempotency';
import { rateLimit } from '@platform/middleware/rate-limit';
import { validate } from '@platform/middleware/validate';
import * as paymentService from './payment.service';
import * as paymentRepository from './payment.repository';

export const paymentRouter: Router = Router();

const ReferenceParamSchema = z.object({ id: z.string().min(1) });

const paymentLimit = rateLimit({ name: 'payment-create', key: 'user', points: 10, duration: 60 });

/**
 * Registers the four endpoints every gateway group shares.
 *
 * The paths differ because each provider's own vocabulary differs — Stripe has
 * intents, the other three have orders — and the frontend's adapters are
 * already written against those paths and against provider-native response
 * bodies. The backend was shaped to fit them deliberately (API.md §12); the
 * alternative was one canonical endpoint and four rewritten adapters on the
 * client, which would have meant touching the payment abstraction that already
 * works.
 *
 * What every group shares: the canonical `PaymentRequest` body, a mandatory
 * `Idempotency-Key`, an amount taken from the order rather than the request,
 * and a provider-native payload back.
 */
function registerGateway(options: {
  gateway: GatewayId;
  /** e.g. `payments/stripe/intents` */
  basePath: string;
  /** Providers that authorise then capture. */
  capture?: boolean;
  /** Providers that hand the buyer back with something to verify. */
  verify?: boolean;
}): void {
  const { gateway, basePath } = options;

  paymentRouter.post(
    `/${basePath}`,
    authenticate,
    paymentLimit,
    validate({ body: PaymentRequestSchema }),
    idempotent(`POST /${basePath}`),
    asyncHandler(async (req, res) => {
      const request = req.body as PaymentRequest;
      const { providerPayload } = await paymentService.createPayment({
        userId: req.user?.id as string,
        gateway,
        request,
        idempotencyKey: req.header('Idempotency-Key') as string,
      });

      res.set('Cache-Control', 'private, no-store');
      res.status(201).json(providerPayload);
    }),
  );

  paymentRouter.get(
    `/${basePath}/:id`,
    authenticate,
    validate({ params: ReferenceParamSchema }),
    asyncHandler(async (req, res) => {
      const { providerPayload } = await paymentService.refreshStatus(
        gateway,
        req.params['id'] as string,
        req.user?.id as string,
      );
      res.set('Cache-Control', 'private, no-store');
      res.json(providerPayload);
    }),
  );

  if (options.capture === true) {
    paymentRouter.post(
      `/${basePath}/:id/capture`,
      authenticate,
      validate({ params: ReferenceParamSchema }),
      asyncHandler(async (req, res) => {
        const { providerPayload } = await paymentService.capture(
          gateway,
          req.params['id'] as string,
          req.user?.id as string,
        );
        res.set('Cache-Control', 'private, no-store');
        res.json(providerPayload);
      }),
    );
  }

  if (options.verify === true) {
    paymentRouter.post(
      `/${basePath}/:id/verify`,
      authenticate,
      validate({ params: ReferenceParamSchema }),
      asyncHandler(async (req, res) => {
        const { providerPayload } = await paymentService.verifyReturn(
          gateway,
          req.params['id'] as string,
          req.body,
          req.user?.id as string,
        );
        res.set('Cache-Control', 'private, no-store');
        res.json(providerPayload);
      }),
    );
  }
}

registerGateway({ gateway: 'stripe', basePath: 'payments/stripe/intents' });
registerGateway({ gateway: 'razorpay', basePath: 'payments/razorpay/orders', verify: true });
registerGateway({ gateway: 'paypal', basePath: 'payments/paypal/orders', capture: true });
registerGateway({ gateway: 'cashfree', basePath: 'payments/cashfree/orders', verify: true });

/**
 * Stripe confirms in-page through the client secret, so this endpoint exists
 * only to let the client force a re-read after `stripe.confirmCardPayment`
 * resolves. It reports; it does not confirm on the client's behalf.
 */
paymentRouter.post(
  '/payments/stripe/intents/:id/confirm',
  authenticate,
  validate({ params: ReferenceParamSchema }),
  asyncHandler(async (req, res) => {
    const { providerPayload } = await paymentService.refreshStatus(
      'stripe',
      req.params['id'] as string,
      req.user?.id as string,
    );
    res.set('Cache-Control', 'private, no-store');
    res.json(providerPayload);
  }),
);

/* ── Payment history ─────────────────────────────────────────────────────── */

const HistoryQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(60).default(20),
  status: z
    .enum(['created', 'requires_action', 'processing', 'succeeded', 'failed', 'cancelled', 'refunded', 'partially_refunded'])
    .optional(),
  gateway: GatewayIdSchema.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

/**
 * Every attempt, **including the failures**.
 *
 * A buyer whose card was declined and who then paid by UPI has two rows here,
 * and needs both: the first explains the message their bank sent them. What is
 * absent is anything from the provider's side of the conversation — no raw
 * webhook payloads, no references beyond the one on their own payment, no
 * reconciliation notes.
 */
paymentRouter.get(
  '/payments/history',
  authenticate,
  validate({ query: HistoryQuerySchema }),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof HistoryQuerySchema>;

    const { rows, totalItems } = await paymentRepository.historyForUser(
      req.user?.id as string,
      {
        ...(q.status === undefined ? {} : { status: q.status }),
        ...(q.gateway === undefined ? {} : { gateway: q.gateway }),
        ...(q.from === undefined ? {} : { from: q.from }),
        ...(q.to === undefined ? {} : { to: q.to }),
      },
      q.page,
      q.pageSize,
    );

    const totalPages = Math.ceil(totalItems / q.pageSize);
    res.set('Cache-Control', 'private, no-store');
    res.json({
      items: rows.map((row) => ({
        id: row.id,
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        gateway: row.gateway,
        gatewayReference: row.gatewayReference,
        methodType: row.methodType,
        status: row.status,
        amount: { amountMinor: row.amountMinor, currency: row.currency },
        failureCode: row.failureCode,
        failureMessage: row.failureMessage,
        createdAt: row.createdAt.toISOString(),
        settledAt: row.settledAt === null ? null : row.settledAt.toISOString(),
        receiptNumber: row.receiptNumber,
      })),
      page: { page: q.page, pageSize: q.pageSize, totalItems, totalPages, hasNext: q.page < totalPages },
    });
  }),
);

export const paymentRoutes: RequestHandler = paymentRouter;
