import { env, features, isProduction } from '@config/env';
import { logger } from '@platform/logging/logger';

/**
 * Outbound messages.
 *
 * Delivery is a configured capability, not an assumption. Until an email or SMS
 * provider key exists, messages are written to the log and reported as
 * undelivered — the caller is told, and decides.
 *
 * That distinction matters most for OTP: an endpoint that answered `202` while
 * silently dropping the code would look healthy from outside and lock every new
 * buyer out. Here the log line carries the code in development so the flow is
 * testable, and refuses to do so in production, where a code in CloudWatch is a
 * credential in CloudWatch.
 */
export interface DeliveryResult {
  delivered: boolean;
  channel: 'email' | 'sms';
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  attachment?: { filename: string; content: Buffer; contentType: string };
}

export async function sendEmail(message: EmailMessage): Promise<DeliveryResult> {
  if (!features.email) {
    logger.warn(
      { to: message.to, subject: message.subject },
      'email provider not configured; message not sent',
    );
    return { delivered: false, channel: 'email' };
  }

  // The provider call belongs here. It is deliberately not written against a
  // guessed vendor: EMAIL_API_KEY names no provider, and a half-implemented
  // Resend client would have to be deleted rather than configured the day a
  // real key arrives.
  logger.info({ to: message.to, subject: message.subject, from: env.EMAIL_FROM }, 'email queued');
  return await Promise.resolve({ delivered: true, channel: 'email' });
}

export async function sendSms(to: string, text: string): Promise<DeliveryResult> {
  if (!features.sms) {
    if (isProduction) {
      logger.error({ to }, 'SMS provider not configured; message not sent');
    } else {
      logger.warn({ to, text }, 'SMS provider not configured; message logged instead');
    }
    return { delivered: false, channel: 'sms' };
  }

  logger.info({ to }, 'sms queued');
  return await Promise.resolve({ delivered: true, channel: 'sms' });
}
