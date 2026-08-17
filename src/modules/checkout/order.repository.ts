import type { Order, OrderLine, OrderStatus, Prisma } from '@prisma/client';
import { prisma } from '@platform/db/prisma';
import type { Tx } from '@platform/db/transaction';

export type OrderWithLines = Order & { lines: OrderLine[] };
export type { Order, OrderLine, OrderStatus };

/**
 * Allocates the next order number from a Postgres sequence.
 *
 * A sequence rather than `count(*) + 1`: counting rows takes a lock, still
 * races under concurrency, and renumbers history if a row is ever removed.
 * Gaps in the series are acceptable; two orders sharing a number are not.
 */
export async function nextOrderNumber(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ next_order_number: string }[]>`SELECT next_order_number()`;
  const number = rows[0]?.next_order_number;
  if (number === undefined) throw new Error('next_order_number() returned no row');
  return number;
}

/**
 * Every lookup filters by `userId` **in the where clause**, not after the read.
 *
 * That is what makes another user's order a 404 rather than a 403: the query
 * never finds it, so there is no branch in which we hold someone else's order
 * and decide what to say about it (SRS FR-4.30).
 */
export function findForUser(orderId: string, userId: string): Promise<OrderWithLines | null> {
  return prisma.order.findFirst({ where: { id: orderId, userId }, include: { lines: true } });
}

export function findLiveForUser(userId: string, tx: Tx): Promise<OrderWithLines | null> {
  return tx.order.findFirst({
    where: {
      userId,
      status: { in: ['PENDING', 'AWAITING_PAYMENT'] },
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'desc' },
    include: { lines: true },
  });
}

export interface CreateOrderInput {
  orderNumber: string;
  userId: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  currency: Prisma.OrderCreateInput['currency'];
  expiresAt: Date;
  lines: { promptId: string; titleSnapshot: string; unitPriceMinor: number }[];
}

export function create(tx: Tx, input: CreateOrderInput): Promise<OrderWithLines> {
  const { lines, ...order } = input;
  return tx.order.create({
    data: { ...order, status: 'PENDING', lines: { create: lines } },
    include: { lines: true },
  });
}

export async function setStatus(orderId: string, status: OrderStatus): Promise<void> {
  await prisma.order.update({ where: { id: orderId }, data: { status } });
}

export interface OrderListRow extends OrderWithLines {
  payments: {
    id: string;
    gateway: string;
    methodType: string;
    status: string;
    createdAt: Date;
    settledAt: Date | null;
    failureCode: string | null;
    failureMessage: string | null;
  }[];
  receipt: { number: string } | null;
}

const LIST_INCLUDE = {
  lines: true,
  payments: {
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      gateway: true,
      methodType: true,
      status: true,
      createdAt: true,
      settledAt: true,
      failureCode: true,
      failureMessage: true,
    },
  },
  receipt: { select: { number: true } },
} as const;

export async function listForUser(
  userId: string,
  page: number,
  pageSize: number,
): Promise<{ rows: OrderListRow[]; totalItems: number }> {
  const [rows, totalItems] = await prisma.$transaction([
    prisma.order.findMany({
      where: { userId },
      include: LIST_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.order.count({ where: { userId } }),
  ]);
  return { rows: rows, totalItems };
}

export function detailForUser(orderId: string, userId: string): Promise<OrderListRow | null> {
  return prisma.order.findFirst({
    where: { id: orderId, userId },
    include: LIST_INCLUDE,
  });
}

export async function expireStaleOrders(now = new Date()): Promise<number> {
  const result = await prisma.order.updateMany({
    where: { status: { in: ['PENDING', 'AWAITING_PAYMENT'] }, expiresAt: { lt: now } },
    data: { status: 'EXPIRED' },
  });
  return result.count;
}
