import pino from 'pino';
import { env, isProduction, isTest } from '@config/env';
import { REDACTED, REDACT_PATHS } from './redact';

/**
 * The one logger. Structured JSON in deployed environments so CloudWatch can
 * query it; pretty-printed locally so a developer can read it.
 */
export const logger = pino({
  level: isTest ? 'silent' : isProduction ? 'info' : 'debug',
  redact: { paths: REDACT_PATHS, censor: REDACTED },
  base: { service: 'promptly-backend', env: env.NODE_ENV },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level: (label) => ({ level: label }),
  },
  ...(isProduction || isTest
    ? {}
    : { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } } }),
});

export type Logger = typeof logger;
