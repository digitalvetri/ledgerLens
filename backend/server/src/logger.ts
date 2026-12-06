import pino from 'pino';

/** Structured JSON logs (pino). Secrets are redacted by path. */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { service: process.env.LL_SERVICE ?? 'ledgerlens' },
  redact: {
    paths: ['*.apikey', '*.apiKey', '*.secret', '*.webhookSecret', '*.password', 'headers["x-ll-secret"]', '*.authorization'],
    censor: '[redacted]',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});
export type Logger = typeof logger;
