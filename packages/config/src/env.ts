import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';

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
    EVOLUTION_BASE_URL: z.url(),
    EVOLUTION_GLOBAL_API_KEY: z.string().min(8),
    /** URL Evolution uses to reach the web app's webhook (inside docker this differs from APP_URL). */
    EVOLUTION_WEBHOOK_BASE_URL: z.url().optional(),
    /** 'anthropic' uses each firm's own key (Settings → API keys); 'mock' is for local development and tests. */
    EXTRACTOR: z.enum(['anthropic', 'mock']).default('anthropic'),
    ANTHROPIC_MODEL_PRIMARY: z.string().default('claude-haiku-5-5'),
    ANTHROPIC_MODEL_FALLBACK: z.string().default('claude-sonnet-5-5'),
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
