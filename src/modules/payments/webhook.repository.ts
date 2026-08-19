import type { Prisma } from '@prisma/client';
import { toDbGateway, type GatewayId } from '@domain/payment';
import { prisma } from '@platform/db/prisma';
import { isUniqueViolation } from '@platform/db/transaction';

export type WebhookOutcome = 'PROCESSED' | 'IGNORED' | 'FAILED';

/**
 * Records an event, once.
 *
 * The unique index on `(gateway, eventId)` is what makes a redelivered webhook
 * a no-op (SRS FR-5.33), and `false` from here means "we have seen this one".
 * Insert-and-catch rather than check-then-insert: two deliveries of the same
 * event arriving simultaneously is the normal case for a provider that retries,
 * and only the database can settle that race.
 */
export async function recordOnce(
  gateway: GatewayId,
  event: { eventId: string; eventType: string; payload: unknown },
): Promise<boolean> {
  try {
    await prisma.webhookEvent.create({
      data: {
        gateway: toDbGateway(gateway),
        eventId: event.eventId,
        eventType: event.eventType,
        payload: event.payload as Prisma.InputJsonValue,
        status: 'RECEIVED',
      },
    });
    return true;
  } catch (cause) {
    if (isUniqueViolation(cause)) return false;
    throw cause;
  }
}

export async function markStatus(
  gateway: GatewayId,
  eventId: string,
  status: WebhookOutcome,
  error?: string,
): Promise<void> {
  await prisma.webhookEvent.updateMany({
    where: { gateway: toDbGateway(gateway), eventId },
    data: { status, processedAt: new Date(), ...(error === undefined ? {} : { error }) },
  });
}
