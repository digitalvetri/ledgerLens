import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PostgresJsDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const envInt = (k: string, d: number) => {
  const n = Number(process.env[k]);
  return Number.isFinite(n) && n > 0 ? n : d;
};

/**
 * Pool with hard limits so one slow query or a leaked transaction can never take the database down:
 * pool size (DB_POOL_MAX), per-statement timeout (DB_STATEMENT_TIMEOUT_MS), idle-in-transaction timeout,
 * idle connection timeout (DB_IDLE_TIMEOUT_S) and a max connection lifetime.
 */
export function createDb(
  url: string,
  opts: { max?: number; statementTimeoutMs?: number; appName?: string } = {},
): { db: Db; close: () => Promise<void> } {
  const client = postgres(url, {
    max: opts.max ?? envInt('DB_POOL_MAX', 10),
    idle_timeout: envInt('DB_IDLE_TIMEOUT_S', 20),
    connect_timeout: envInt('DB_CONNECT_TIMEOUT_S', 10),
    max_lifetime: 60 * 30,
    onnotice: () => {},
    connection: {
      application_name: opts.appName ?? process.env.DB_APP_NAME ?? 'ledgerlens',
      statement_timeout: opts.statementTimeoutMs ?? envInt('DB_STATEMENT_TIMEOUT_MS', 30_000),
      idle_in_transaction_session_timeout: envInt('DB_IDLE_TX_TIMEOUT_MS', 60_000),
    },
  });
  return { db: drizzle(client, { schema, casing: 'snake_case' }), close: () => client.end({ timeout: 5 }) };
}

const TRANSIENT_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'CONNECTION_CLOSED', 'CONNECTION_ENDED', 'CONNECT_TIMEOUT', 'CONNECTION_DESTROYED', '57P01', '57P02', '57P03', '53300', '40001', '40P01']);
/** Connection drops, server restarts, too many connections, serialization failures/deadlocks. */
export function isTransientDbError(e: unknown): boolean {
  const err = e as { code?: string; cause?: unknown } | null;
  if (!err) return false;
  if (err.code && (TRANSIENT_CODES.has(err.code) || err.code.startsWith('08'))) return true;
  return err.cause ? isTransientDbError(err.cause) : false;
}

/** Retries `fn` on transient database errors (whole transaction re-runs; it was rolled back). */
export async function withDbRetry<T>(fn: () => Promise<T>, attempts = envInt('DB_RETRY_ATTEMPTS', 3)): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts || !isTransientDbError(e)) throw e;
      await new Promise((r) => setTimeout(r, 200 * 2 ** (i - 1) + Math.floor(Math.random() * 100)));
    }
  }
}

let app: ReturnType<typeof createDb> | undefined;
/** Process-wide pool using the app role (DATABASE_URL — RLS applies). */
export function appDb(): Db {
  if (!app) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    app = createDb(url);
  }
  return app.db;
}
export async function closeAppDb() {
  await app?.close();
  app = undefined;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The only way tenant data is touched. Opens a transaction and sets app.firm_id with SET LOCAL semantics,
 * so RLS scopes every statement inside `fn` to this firm. Never call tenant tables outside of this.
 */
export async function withFirm<T>(
  firmId: string,
  fn: (tx: Tx) => Promise<T>,
  opts: { userId?: string; db?: Db } = {},
): Promise<T> {
  if (!UUID_RE.test(firmId)) throw new Error('withFirm: invalid firm id');
  const db = opts.db ?? appDb();
  return withDbRetry(() =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.firm_id', ${firmId}, true)`);
      if (opts.userId) await tx.execute(sql`select set_config('app.user_id', ${opts.userId}, true)`);
      return fn(tx);
    }),
  );
}
