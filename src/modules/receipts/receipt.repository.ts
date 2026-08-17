import type { Receipt } from '@prisma/client';
import { prisma } from '@platform/db/prisma';

export type { Receipt };

/**
 * A receipt with everything it must say.
 *
 * The lines come from the **order**, whose titles and prices were snapshotted
 * at checkout, and the total comes from the **payment**. Neither is re-read from
 * the catalogue: a receipt is a record of what happened, and a catalogue edit
 * two months later must not change what a buyer was charged (BRL-15).
 */
const FULL_INCLUDE = {
  order: { select: { orderNumber: true, subtotalMinor: true, taxMinor: true, lines: true } },
} as const;

export type ReceiptWithOrder = Receipt & {
  order: {
    orderNumber: string;
    subtotalMinor: number;
    taxMinor: number;
    lines: { promptId: string; titleSnapshot: string; unitPriceMinor: number }[];
  };
};

export function byNumberForUser(number: string, userId: string): Promise<ReceiptWithOrder | null> {
  return prisma.receipt.findFirst({
    where: { number, userId },
    include: FULL_INCLUDE,
  });
}

export function byPaymentId(paymentId: string): Promise<ReceiptWithOrder | null> {
  return prisma.receipt.findUnique({
    where: { paymentId },
    include: FULL_INCLUDE,
  });
}

export async function listForUser(
  userId: string,
  page: number,
  pageSize: number,
): Promise<{ rows: ReceiptWithOrder[]; totalItems: number }> {
  const [rows, totalItems] = await prisma.$transaction([
    prisma.receipt.findMany({
      where: { userId },
      include: FULL_INCLUDE,
      orderBy: [{ issuedAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.receipt.count({ where: { userId } }),
  ]);
  return { rows: rows, totalItems };
}

export async function attachPdf(receiptId: string, pdfKey: string): Promise<void> {
  await prisma.receipt.update({
    where: { id: receiptId },
    data: { pdfKey, pdfGeneratedAt: new Date() },
  });
}
