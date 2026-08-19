import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '@platform/http/async-handler';
import { authenticate } from '@platform/middleware/authenticate';
import { validate } from '@platform/middleware/validate';
import * as receiptService from './receipt.service';

export const receiptRouter: Router = Router();

const NumberParamSchema = z.object({ number: z.string().regex(/^[A-Z]{3}-\d{4}-\d{4,}$/) });

receiptRouter.get(
  '/receipts',
  authenticate,
  validate({
    query: z.object({
      page: z.coerce.number().int().positive().default(1),
      pageSize: z.coerce.number().int().positive().max(60).default(20),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { page, pageSize } = req.query as unknown as { page: number; pageSize: number };
    const { items, totalItems } = await receiptService.listReceipts(
      req.user?.id as string,
      page,
      pageSize,
    );

    const totalPages = Math.ceil(totalItems / pageSize);
    res.set('Cache-Control', 'private, no-store');
    res.json({
      items,
      page: { page, pageSize, totalItems, totalPages, hasNext: page < totalPages },
    });
  }),
);

receiptRouter.get(
  '/receipts/:number',
  authenticate,
  validate({ params: NumberParamSchema }),
  asyncHandler(async (req, res) => {
    // Scoped by userId inside the query: another buyer's receipt is a 404.
    const receipt = await receiptService.getReceipt(
      req.params['number'] as string,
      req.user?.id as string,
    );
    res.set('Cache-Control', 'private, no-store');
    res.json(receipt);
  }),
);

/**
 * The PDF.
 *
 * Rendered from the same record the JSON endpoint returns, which is what makes
 * the two agree by construction rather than by review. Streamed as an
 * attachment named after the receipt, so a buyer who saves several can tell
 * them apart in a downloads folder.
 */
receiptRouter.get(
  '/receipts/:number/pdf',
  authenticate,
  validate({ params: NumberParamSchema }),
  asyncHandler(async (req, res) => {
    const number = req.params['number'] as string;
    const { pdf } = await receiptService.getReceiptPdf(number, req.user?.id as string);

    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `attachment; filename="${number}.pdf"`);
    res.set('Cache-Control', 'private, no-store');
    res.send(pdf);
  }),
);
