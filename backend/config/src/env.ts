import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';

/** Optional positive whole number (e.g. "20"); empty means "use the default". */
const posInt = (def: number) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === '') return def;
      const n = Number(v);
      if (!Number.isInteger(n) || n <= 0) {
        ctx.addIssue({ code: 'custom', message: 'must be a positive whole number' });
        return z.NEVER;
      }
      return n;
    });

const bool = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

/**
 * Every env var from Appendix A, validated at boot. Missing/invalid → process exits with a readable error.
 * Provider switches (EXTRACTOR, EMAIL_PROVIDER) let local dev run without third-party keys; in production the real
 * providers are required. AI keys are not platform env vars: each firm brings its own (Settings → API keys).
 */
export const envSchema = z
  .object({
    APP_URL: z.url(),
    NODE_ENV: z.enum(['development', 'test', 'production']),
    /** Deployment environment. NODE_ENV is always 'production' for next build/start, so policy keys off this. */
    APP_ENV: z.enum(['development', 'staging', 'production']).default('development'),
    DATABASE_URL: z.string().startsWith('postgres'),
    DATABASE_ADMIN_URL: z.string().startsWith('postgres'),
    REDIS_URL: z.string().startsWith('redis'),
    ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
    BETTER_AUTH_SECRET: z.string().min(32),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    // User login → Connect Kanakku. All three set, or the feature is switched off and hidden.
    KANAKKU_URL: z.union([z.literal(''), z.url()]).optional(),
    KANAKKU_CLIENT_ID: z.string().optional(),
    KANAKKU_CLIENT_SECRET: z.string().optional(),
    /** User logins made on or after this day must connect Kanakku first (YYYY-MM-DD); empty = nobody has to. */
    KANAKKU_REQUIRED_FROM: z.union([z.literal(''), z.iso.date()]).optional(),
    EVOLUTION_BASE_URL: z.url(),
    EVOLUTION_GLOBAL_API_KEY: z.string().min(8),
    /** URL Evolution uses to reach the web app's webhook (inside docker this differs from APP_URL). */
    EVOLUTION_WEBHOOK_BASE_URL: z.url().optional(),
    /** 'anthropic' uses each firm's own key (Settings → API keys); 'mock' is for local development and tests. */
    EXTRACTOR: z.enum(['anthropic', 'mock']).default('anthropic'),
    ANTHROPIC_MODEL_PRIMARY: z.string().default('claude-haiku-5-5'),
    ANTHROPIC_MODEL_FALLBACK: z.string().default('claude-sonnet-5-5'),
    /** Model for reading bank statements; empty = ANTHROPIC_MODEL_FALLBACK. */
    ANTHROPIC_MODEL_STATEMENT: z.string().optional(),
    // Database connection limits (backend/db/src/client.ts). All optional; defaults suit a small VPS.
    DB_POOL_MAX: posInt(10),
    DB_STATEMENT_TIMEOUT_MS: posInt(30_000),
    DB_IDLE_TIMEOUT_S: posInt(20),
    DB_CONNECT_TIMEOUT_S: posInt(10),
    DB_IDLE_TX_TIMEOUT_MS: posInt(60_000),
    DB_RETRY_ATTEMPTS: posInt(3),
    DB_APP_NAME: z.string().optional(),
    // Backups (db-ops jobs, backend/db/src/backup.ts). All optional.
    /** Bucket for encrypted backups; default `${S3_BUCKET}-backups`. */
    BACKUP_BUCKET: z.string().optional(),
    BACKUP_PREFIX: z.string().default('db/'),
    BACKUP_RETENTION_DAYS: posInt(14),
    /** Separate 32-byte base64 key for backups; default ENCRYPTION_KEY. */
    BACKUP_ENCRYPTION_KEY: z
      .string()
      .optional()
      .refine((v) => !v || Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
    /** A user that may create/drop databases, for the weekly restore test (default locally: postgres/postgres). */
    RESTORE_SUPERUSER_URL: z.union([z.literal(''), z.string().startsWith('postgres')]).optional(),
    PG_DUMP: z.string().optional(),
    PG_RESTORE: z.string().optional(),
    S3_ENDPOINT: z.url(),
    S3_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    EMAIL_PROVIDER: z.enum(['resend', 'smtp', 'log']).default('resend'),
    /** Used when EMAIL_PROVIDER=smtp (local Mailpit in dev). */
    SMTP_URL: z.string().optional(),
    RESEND_API_KEY: z.string().optional(),
    EMAIL_FROM: z.string().min(3),
    SENTRY_DSN: z.string().optional(),
    SUPERADMIN_EMAILS: z
      .string()
      .default('')
      .transform((s) => s.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
    TRUST_PROXY: bool,
  })
  .superRefine((e, ctx) => {
    const need = (cond: boolean, key: string, why: string) => {
      if (cond) ctx.addIssue({ code: 'custom', path: [key], message: why });
    };
    need(e.EMAIL_PROVIDER === 'resend' && !e.RESEND_API_KEY, 'RESEND_API_KEY', 'required when EMAIL_PROVIDER=resend');
    need(e.EMAIL_PROVIDER === 'smtp' && !e.SMTP_URL, 'SMTP_URL', 'required when EMAIL_PROVIDER=smtp');
    if (e.APP_ENV === 'production') {
      need(e.EXTRACTOR === 'mock', 'EXTRACTOR', 'mock extractor is not allowed in production');
    }
  });

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {}

/**
 * Local dev convenience: load the monorepo's root .env (nearest .env walking up from cwd) into process.env, without
 * overriding variables that are already set. Skipped in production, where the platform injects real env vars.
 * Needed because Next/turbo may run server code in processes that never saw next.config's env loading.
 */
export function loadDotEnv() {
  if (process.env.APP_ENV === 'production' || process.env.LL_SKIP_DOTENV) return;
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const f = join(dir, '.env');
    if (existsSync(f)) {
      process.loadEnvFile(f);
      return;
    }
    const up = dirname(dir);
    if (up === dir) return;
    dir = up;
  }
}

export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  if (source === process.env) loadDotEnv();
  const res = envSchema.safeParse(source);
  if (!res.success) {
    const lines = res.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new EnvError(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  return res.data;
}

let cached: Env | undefined;
/** Lazily validated, process-wide env. Throws EnvError (fail fast) on first access if invalid. */
export function env(): Env {
  cached ??= parseEnv();
  return cached;
}
