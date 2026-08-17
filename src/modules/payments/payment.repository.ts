import type { Payment, Prisma } from '@prisma/client';
import type { Currency } from '@domain/money';
import {
  fromDbGateway,
  fromDbMethod,
  fromDbStatus,
  toDbGateway,
  toDbMethod,
  toDbStatus,
  type GatewayId,
  type PaymentMethodType,
  type PaymentStatus,
} from '@domain/payment';
import { prisma } from '@platform/db/prisma';
import type { Tx } from '@platform/db/transaction';

/**
 * A payment in the canonical vocabulary.
 *
 * Prisma stores `SUCCEEDED`; the frontend, the state machine and every service
 * in this module speak `succeeded`. The translation happens here and only here,
 * which is why nothing above this file ever has to remember which case it is
 * holding.
 */
export interface PaymentRecord {
  id: string;
  orderId: string;
  userId: string;
  gateway: GatewayId;
  gatewayReference: string;
  status: PaymentStatus;
  methodType: PaymentMethodType;
  amountMinor: number;
  currency: Currency;
  idempotencyKey: string;
  failureCode: string | null;
  failureMessage: string | null;
  settledAt: Date | null;
  createdAt: Date;
}

export function toRecord(row: Payment): PaymentRecord {
  return {
    id: row.id,
    orderId: row.orderId,
    userId: row.userId,
    gateway: fromDbGateway(row.gateway),
    gatewayReference: row.gatewayReference,
    status: fromDbStatus(row.status),
    methodType: fromDbMethod(row.methodType),
    amountMinor: row.amountMinor,
    currency: row.currency,
    idempotencyKey: row.idempotencyKey,
    failureCode: row.failureCode,
    failureMessage: row.failureMessage,
    settledAt: row.settledAt,
    createdAt: row.createdAt,
  };
}

export interface CreatePaymentRow {
  orderId: string;
  userId: string;
  gateway: GatewayId;
  methodType: PaymentMethodType;
  amountMinor: number;
  currency: Currency;
  idempotencyKey: string;
}

/**
 * Records the attempt **before** the provider is called.
 *
 * The partial unique index `payments_one_live_per_order` rejects a second
 * non-terminal attempt on the same order, which is what turns two checkout tabs
 * into one charge and a `409` rather than two charges (SRS FR-5.23).
 */
export async function create(input: CreatePaymentRow): Promise<PaymentRecord> {
  const row = await prisma.payment.create({
    data: {
      orderId: input.orderId,
      userId: input.userId,
      gateway: toDbGateway(input.gateway),
      gatewayReference: '', // filled the moment the provider answers
      status: 'CREATED',
      methodType: toDbMethod(input.methodType),
      amountMinor: input.amountMinor,
      currency: input.currency,
      idempotencyKey: input.idempotencyKey,
    },
  });
  return toRecord(row);
}

export async function attachReference(paymentId: string, gatewayReference: string): Promise<void> {
  await prisma.payment.update({ where: { id: paymentId }, data: { gatewayReference } });
}

export async function byId(paymentId: string): Promise<PaymentRecord | null> {
  const row = await prisma.payment.findUnique({ where: { id: paymentId } });
  return row === null ? null : toRecord(row);
}

export async function byIdForUser(paymentId: string, userId: string): Promise<PaymentRecord | null> {
  const row = await prisma.payment.findFirst({ where: { id: paymentId, userId } });
  return row === null ? null : toRecord(row);
}

export async function byGatewayReference(
  gateway: GatewayId,
  gatewayReference: string,
): Promise<PaymentRecord | null> {
  const row = await prisma.payment.findFirst({
    where: { gateway: toDbGateway(gateway), gatewayReference },
    orderBy: { createdAt: 'desc' },
  });
  return row === null ? null : toRecord(row);
}

/**
 * Applies a status change and appends the event that explains it.
 *
 * The two are one transaction because a payment whose status moved with no
 * `PaymentEvent` to say why is an audit hole — and `payment_events` is
 * append-only at the database level (BRL-14), so the record cannot later be
 * tidied up.
 */
export async function transitionTo(
  payment: PaymentRecord,
  to: PaymentStatus,
  source: 'API' | 'WEBHOOK' | 'POLL' | 'RECONCILIATION' | 'ADMIN',
  rawPayload: unknown,
  failure?: { code: string; message: string },
): Promise<void> {
  if (payment.status === to && failure === undefined) return;

  await prisma.$transaction([
    prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: toDbStatus(to),
        ...(failure === undefined
          ? {}
          : { failureCode: failure.code, failureMessage: failure.message }),
      },
    }),
    prisma.paymentEvent.create({
      data: {
        paymentId: payment.id,
        fromStatus: toDbStatus(payment.status),
        toStatus: toDbStatus(to),
        source,
        rawPayload: rawPayload as Prisma.InputJsonValue,
      },
    }),
  ]);
}

/** Non-terminal attempts older than a cutoff — the reconciliation sweep's input. */
export async function findNonTerminalOlderThan(
  cutoff: Date,
  limit: number,
): Promise<PaymentRecord[]> {
  const rows = await prisma.payment.findMany({
    where: {
      status: { in: ['CREATED', 'REQUIRES_ACTION', 'PROCESSING'] },
      createdAt: { lt: cutoff },
      gatewayReference: { not: '' },
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  return rows.map(toRecord);
}

export interface HistoryFilters {
  status?: PaymentStatus;
  gateway?: GatewayId;
  from?: Date;
  to?: Date;
}

export interface HistoryRow extends PaymentRecord {
  orderNumber: string;
  receiptNumber: string | null;
}

export async function historyForUser(
  userId: string,
  filters: HistoryFilters,
  page: number,
  pageSize: number,
): Promise<{ rows: HistoryRow[]; totalItems: number }> {
  const where: Prisma.PaymentWhereInput = {
    userId,
    ...(filters.status === undefined ? {} : { status: toDbStatus(filters.status) }),
    ...(filters.gateway === undefined ? {} : { gateway: toDbGateway(filters.gateway) }),
    ...(filters.from === undefined && filters.to === undefined
      ? {}
      : {
          createdAt: {
            ...(filters.from === undefined ? {} : { gte: filters.from }),
            ...(filters.to === undefined ? {} : { lte: filters.to }),
          },
        }),
  };

  const [rows, totalItems] = await prisma.$transaction([
    prisma.payment.findMany({
      where,
      include: {
        order: { select: { orderNumber: true } },
        receipt: { select: { number: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.payment.count({ where }),
  ]);

  return {
    rows: rows.map((row) => ({
      ...toRecord(row),
      orderNumber: row.order.orderNumber,
      receiptNumber: row.receipt?.number ?? null,
    })),
    totalItems,
  };
}

/** Used inside the settlement transaction, where the row must already be locked. */
export function updateSettled(
  tx: Tx,
  paymentId: string,
  gatewayReference: string,
): Promise<unknown> {
  return tx.payment.update({
    where: { id: paymentId },
    data: { status: 'SUCCEEDED', settledAt: new Date(), gatewayReference },
  });
}
