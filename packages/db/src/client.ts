import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PostgresJsDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function createDb(url: string, opts: { max?: number } = {}): { db: Db; close: () => Promise<void> } {
  const client = postgres(url, { max: opts.max ?? 10, idle_timeout: 20, connect_timeout: 10 });
  return { db: drizzle(client, { schema, casing: 'snake_case' }), close: () => client.end({ timeout: 5 }) };
}

let app: ReturnType<typeof createDb> | undefined;
/** Process-wide pool using the app role (DATABASE_URL — RLS applies). */
export function appDb(): Db {
  if (!app) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    app = createDb(url, { max: Number(process.env.DB_POOL_MAX ?? 10) });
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
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.firm_id', ${firmId}, true)`);
    if (opts.userId) await tx.execute(sql`select set_config('app.user_id', ${opts.userId}, true)`);
    return fn(tx);
  });
}
