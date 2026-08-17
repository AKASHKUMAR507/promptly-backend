import type { Prisma } from '@prisma/client';
import { prisma } from '@platform/db/prisma';
import { LISTING_SELECT, type PromptListingRow } from '@modules/catalogue/listing.mapper';

/**
 * The library projection.
 *
 * Built on `LISTING_SELECT`, which is the same shape the public gallery uses
 * and therefore carries no `promptText`. That is not an oversight: the library
 * says *what you own*, and `GET /prompts/:id/full` is what releases it
 * (SRS FR-6.12). Owning a prompt does not mean every list endpoint should start
 * shipping the product.
 */
export interface LibraryRow {
  prompt: PromptListingRow;
  grantedAt: Date;
  orderId: string;
  orderNumber: string;
  receiptNumber: string | null;
}

export type LibrarySort = 'acquired_desc' | 'acquired_asc' | 'title_asc';

const ORDER_BY: Record<LibrarySort, Prisma.EntitlementOrderByWithRelationInput[]> = {
  // Every sort is tie-broken, so a paginating client cannot see one row twice
  // and miss another.
  acquired_desc: [{ grantedAt: 'desc' }, { id: 'asc' }],
  acquired_asc: [{ grantedAt: 'asc' }, { id: 'asc' }],
  title_asc: [{ prompt: { title: 'asc' } }, { id: 'asc' }],
};

export interface LibraryFilters {
  category?: string;
  query?: string;
  sort: LibrarySort;
}

export async function listForUser(
  userId: string,
  filters: LibraryFilters,
  page: number,
  pageSize: number,
): Promise<{ rows: LibraryRow[]; totalItems: number }> {
  const where: Prisma.EntitlementWhereInput = {
    userId,
    ...(filters.category === undefined
      ? {}
      : { prompt: { category: { name: filters.category } } }),
    ...(filters.query === undefined
      ? {}
      : {
          prompt: {
            ...(filters.category === undefined ? {} : { category: { name: filters.category } }),
            // Title only. Searching the library over `promptText` would be a
            // second way for the product to influence a response the paywall
            // did not authorise — and the buyer already owns these, so a title
            // match is all the filter they need.
            title: { contains: filters.query, mode: 'insensitive' },
          },
        }),
  };

  const [rows, totalItems] = await prisma.$transaction([
    prisma.entitlement.findMany({
      where,
      select: {
        grantedAt: true,
        orderId: true,
        prompt: { select: LISTING_SELECT },
      },
      orderBy: ORDER_BY[filters.sort],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.entitlement.count({ where }),
  ]);

  // `Entitlement.orderId` is a plain column rather than a relation, so the
  // order numbers are fetched in a second query keyed on the page's ids. One
  // extra round trip for at most `pageSize` orders, rather than a foreign key
  // whose cascade rules would have to be argued about on a table that must
  // never lose a row.
  const orders = await prisma.order.findMany({
    where: { id: { in: [...new Set(rows.map((row) => row.orderId))] } },
    select: { id: true, orderNumber: true, receipt: { select: { number: true } } },
  });
  const byOrderId = new Map(orders.map((order) => [order.id, order]));

  return {
    rows: rows.map((row) => {
      const order = byOrderId.get(row.orderId);
      return {
        prompt: row.prompt,
        grantedAt: row.grantedAt,
        orderId: row.orderId,
        orderNumber: order?.orderNumber ?? '',
        receiptNumber: order?.receipt?.number ?? null,
      };
    }),
    totalItems,
  };
}
