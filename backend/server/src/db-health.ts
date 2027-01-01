/**
 * Database health for platform admins: the data behind the "Database health" section on /admin/system and
 * GET /api/admin/db-ops. Uses the owner connection (DATABASE_ADMIN_URL) because ops_runs, the migrations table and
 * size/statistics views are not visible to the app role. Read-only.
 */
import { createDb, desc, eq, opsRuns, sql, type Db } from '@ledgerlens/db';
import journal from '@ledgerlens/db/migrations-journal';
import { enqueue, failedLastDay, queue, QUEUES, type QueueName } from './queues';

export type Light = 'green' | 'amber' | 'red' | 'grey';
export type OpsKind = 'backup' | 'restore_test' | 'health_check';
export type OpsRun = typeof opsRuns.$inferSelect;

/** The nightly data checks. Labels and advice are shown to a non-technical owner — keep them plain. */
export const DB_CHECKS = {
  entries_without_client: {
    label: 'Entries not linked to any client',
    advice: 'Open the entries in Review and pick the right client, or reject them if they are junk.',
  },
  proofs_missing_picture: {
    label: 'Proofs whose picture or message is missing',
    advice: 'The original WhatsApp item was deleted. The entry itself is safe; re-attach a proof if you still have it.',
  },
  entries_missing_picture: {
    label: 'Entries pointing to a picture that no longer exists',
    advice: 'Same as above — the entry is kept, only the link to its picture is broken.',
  },
  bank_lines_without_account: {
    label: 'Bank lines not linked to a bank account',
    advice: 'Open the statement and choose its bank account so its lines show up in the right book.',
  },
  duplicate_bank_lines: {
    label: 'Bank lines that appear twice',
    advice: 'The same statement period was probably uploaded twice in an older version. Ignore or delete the extra lines.',
  },
  matched_lines_missing_entry: {
    label: 'Bank lines matched to an entry that is gone or rejected',
    advice: 'Open Reconcile for that client and press "Reconcile now" so these lines get matched again or shown as unmatched.',
  },
  statements_balance_mismatch: {
    label: 'Statements whose running balance does not add up',
    advice: 'A line is probably missing or was read wrongly. Open the statement and compare it with the bank PDF.',
  },
} as const;
export type DbCheckKey = keyof typeof DB_CHECKS;

export interface DbCheckResult {
  key: DbCheckKey;
  label: string;
  count: number;
  sampleIds: string[];
  /** For the balance check: the first line that does not add up, per sample statement. */
  notes?: Record<string, string>;
}

/** Tables shown in the row-count list (owner-facing names). */
export const MAIN_TABLES: { table: string; label: string }[] = [
  { table: 'firms', label: 'Organizations' },
  { table: 'clients', label: 'Clients' },
  { table: 'captures', label: 'WhatsApp items received' },
  { table: 'transactions', label: 'Book entries' },
  { table: 'entry_proofs', label: 'Proofs attached to entries' },
  { table: 'bank_accounts', label: 'Bank & cash accounts' },
  { table: 'bank_statements', label: 'Bank statements' },
  { table: 'bank_lines', label: 'Bank statement lines' },
  { table: 'share_links', label: 'Shared report links' },
  { table: 'report_snapshots', label: 'Saved report snapshots' },
];

const g = globalThis as unknown as { __llOwnerDb?: ReturnType<typeof createDb> };
/** Small owner-role pool for platform-level ops tables. Never use it for tenant reads in product code. */
export function ownerDb(): Db {
  if (!g.__llOwnerDb) {
    const url = process.env.DATABASE_ADMIN_URL;
    if (!url) throw new Error('DATABASE_ADMIN_URL is not set');
    g.__llOwnerDb = createDb(url, { max: 2, appName: 'ledgerlens-ops' });
  }
  return g.__llOwnerDb.db;
}

const rows = async <T>(db: Db, q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as T[];

/** Every platform admin's email: role 'admin' in the database plus bootstrap SUPERADMIN_EMAILS. */
export async function platformAdminEmails(db: Db = ownerDb()): Promise<string[]> {
  const fromDb = await rows<{ email: string }>(db, sql`select email from "user" where role = 'admin' and coalesce(banned, false) = false`);
  const fromEnv = (process.env.SUPERADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  return [...new Set([...fromDb.map((r) => r.email.toLowerCase()), ...fromEnv])];
}

// ---------------------------------------------------------------- traffic lights (pure, unit-testable)

const HOUR = 3_600_000;
/** Backups are made by hand, so an old one is not a fault; after eight days (a weekly backup was missed) the light asks for a new one. */
export function backupLight(run: Pick<OpsRun, 'status' | 'startedAt'> | null | undefined, now = new Date()): Light {
  if (!run) return 'amber';
  if (run.status === 'failed') return 'red';
  const age = now.getTime() - new Date(run.startedAt).getTime();
  if (run.status === 'running') return age > 2 * HOUR ? 'red' : 'amber';
  return run.status === 'ok' && age <= 8 * 24 * HOUR ? 'green' : 'amber';
}
export function restoreLight(run: Pick<OpsRun, 'status' | 'startedAt'> | null | undefined, now = new Date()): Light {
  if (!run) return 'amber';
  if (run.status === 'failed') return 'red';
  const age = now.getTime() - new Date(run.startedAt).getTime();
  if (run.status === 'running') return age > 2 * HOUR ? 'red' : 'amber';
  return run.status === 'ok' && age <= 8 * 24 * HOUR ? 'green' : 'amber';
}
export function healthLight(run: Pick<OpsRun, 'status' | 'startedAt'> | null | undefined, now = new Date()): Light {
  if (!run) return 'amber';
  if (run.status === 'failed') return 'red';
  const age = now.getTime() - new Date(run.startedAt).getTime();
  if (run.status === 'warning') return 'amber';
  return run.status === 'ok' && age <= 26 * HOUR ? 'green' : 'amber';
}
export function queueLight(c: { waiting: number; failed: number }): Light {
  if (c.failed >= 50 || c.waiting >= 2000) return 'red';
  if (c.failed > 0 || c.waiting >= 200) return 'amber';
  return 'green';
}

export function humanBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n < 0) return '—';
  const u = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return i === 0 ? `${v} bytes` : `${v.toFixed(v >= 10 ? 0 : 1)} ${u[i]}`;
}

// ---------------------------------------------------------------- status

export interface DatabaseHealth {
  checkedAt: string;
  up: { ok: boolean; ms: number | null; error?: string };
  sizeBytes: number | null;
  runs: Record<OpsKind, OpsRun | null>;
  lastGoodBackup: OpsRun | null;
  tables: { table: string; label: string; rows: number; estimated: boolean }[];
  migrations: { applied: number; expected: number; latestAt: string | null; latestName: string | null } | null;
  slow: { mode: 'pg_stat_statements' | 'pg_stat_activity' | 'unavailable'; items: { query: string; seconds: number; calls?: number }[] };
  queues: { name: QueueName; waiting: number; active: number; failed: number; delayed: number }[] | null;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`no answer within ${ms / 1000} s`)), ms))]);
}

export async function latestRuns(db: Db = ownerDb()): Promise<Record<OpsKind, OpsRun | null>> {
  const kinds: OpsKind[] = ['backup', 'restore_test', 'health_check'];
  const res = await Promise.all(kinds.map((k) => db.select().from(opsRuns).where(eq(opsRuns.kind, k)).orderBy(desc(opsRuns.startedAt)).limit(1)));
  return { backup: res[0]![0] ?? null, restore_test: res[1]![0] ?? null, health_check: res[2]![0] ?? null };
}

async function tableCounts(db: Db): Promise<DatabaseHealth['tables']> {
  const names = MAIN_TABLES.map((t) => t.table);
  const est = await rows<{ relname: string; n: number }>(
    db,
    sql`select c.relname, c.reltuples::bigint::float8 as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
        where s.nspname = 'public' and c.relkind = 'r' and c.relname in (${sql.join(names.map((n) => sql`${n}`), sql`, `)})`,
  );
  const byName = new Map(est.map((r) => [r.relname, Number(r.n)]));
  const out: DatabaseHealth['tables'] = [];
  for (const t of MAIN_TABLES) {
    const e = byName.get(t.table);
    if (e === undefined) continue; // table not created yet (older schema)
    // Small or never-analysed tables (-1): an exact count is cheap. Big ones: the planner's estimate.
    if (e < 50_000) {
      const [c] = await rows<{ n: number }>(db, sql`select count(*)::int as n from ${sql.identifier(t.table)}`);
      out.push({ ...t, rows: c?.n ?? 0, estimated: false });
    } else out.push({ ...t, rows: Math.round(e), estimated: true });
  }
  return out;
}

async function migrations(db: Db): Promise<DatabaseHealth['migrations']> {
  const entries = (journal as { entries: { when: number; tag: string }[] }).entries;
  try {
    const [m] = await rows<{ n: number; latest: string | null }>(db, sql`select count(*)::int as n, max(created_at)::text as latest from drizzle.__drizzle_migrations`);
    const latest = m?.latest ? Number(m.latest) : null;
    return {
      applied: m?.n ?? 0,
      expected: entries.length,
      latestAt: latest ? new Date(latest).toISOString() : null,
      latestName: entries.find((e) => e.when === latest)?.tag ?? null,
    };
  } catch {
    return null;
  }
}

async function slowQueries(db: Db): Promise<DatabaseHealth['slow']> {
  try {
    const [ext] = await rows<{ ok: boolean }>(db, sql`select exists(select 1 from pg_extension where extname = 'pg_stat_statements') as ok`);
    if (ext?.ok) {
      const items = await rows<{ query: string; seconds: number; calls: number }>(
        db,
        sql`select left(regexp_replace(query, '\\s+', ' ', 'g'), 160) as query, round((mean_exec_time / 1000)::numeric, 2)::float8 as seconds, calls::int as calls
            from pg_stat_statements where mean_exec_time > 500 and calls > 2 order by mean_exec_time desc limit 5`,
      );
      return { mode: 'pg_stat_statements', items };
    }
  } catch {
    // extension created but not preloaded — fall through to live activity
  }
  try {
    const items = await rows<{ query: string; seconds: number }>(
      db,
      sql`select left(regexp_replace(query, '\\s+', ' ', 'g'), 160) as query, extract(epoch from now() - query_start)::float8 as seconds
          from pg_stat_activity where state = 'active' and pid <> pg_backend_pid() and datname = current_database()
          and now() - query_start > interval '5 seconds' order by query_start limit 5`,
    );
    return { mode: 'pg_stat_activity', items };
  } catch {
    return { mode: 'unavailable', items: [] };
  }
}

async function queueCounts(): Promise<DatabaseHealth['queues']> {
  try {
    return await withTimeout(
      Promise.all(
        Object.values(QUEUES).map(async (name) => {
          const [c, failed] = await Promise.all([queue(name).getJobCounts('waiting', 'active', 'delayed') as Promise<Record<'waiting' | 'active' | 'delayed', number>>, failedLastDay(name)]);
          return { name, waiting: c.waiting ?? 0, active: c.active ?? 0, failed, delayed: c.delayed ?? 0 };
        }),
      ),
      5000,
    );
  } catch {
    return null;
  }
}

/** Everything the Database health section shows. Each part fails soft so one broken piece never hides the rest. */
export async function databaseHealth(dbIn?: Db): Promise<DatabaseHealth> {
  const t0 = Date.now();
  let up: DatabaseHealth['up'];
  let db!: Db;
  try {
    db = dbIn ?? ownerDb();
    await withTimeout(db.execute(sql`select 1`), 3000);
    up = { ok: true, ms: Date.now() - t0 };
  } catch (e) {
    up = { ok: false, ms: null, error: (e as Error).message.replace(/\/\/[^@\s]*@/g, '//***@').slice(0, 200) };
  }
  const queues = await queueCounts();
  if (!up.ok) {
    return { checkedAt: new Date().toISOString(), up, sizeBytes: null, runs: { backup: null, restore_test: null, health_check: null }, lastGoodBackup: null, tables: [], migrations: null, slow: { mode: 'unavailable', items: [] }, queues };
  }
  const soft = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
  const [size, runs, lastGood, tables, mig, slow] = await Promise.all([
    soft(rows<{ n: string }>(db, sql`select pg_database_size(current_database())::text as n`).then((r) => Number(r[0]?.n ?? NaN)), null),
    soft(latestRuns(db), { backup: null, restore_test: null, health_check: null }),
    soft(
      db.select().from(opsRuns).where(sql`${opsRuns.kind} = 'backup' and ${opsRuns.status} = 'ok'`).orderBy(desc(opsRuns.startedAt)).limit(1).then((r) => r[0] ?? null),
      null,
    ),
    soft(tableCounts(db), []),
    soft(migrations(db), null),
    soft(slowQueries(db), { mode: 'unavailable' as const, items: [] }),
  ]);
  return { checkedAt: new Date().toISOString(), up, sizeBytes: size, runs, lastGoodBackup: lastGood, tables, migrations: mig, slow, queues };
}

/** Queue a backup / restore test / health check now. Clicks within the same minute collapse into one job. */
export async function enqueueDbOp(kind: OpsKind, triggeredBy: string) {
  const jobId = `manual-${kind}-${Math.floor(Date.now() / 60_000)}`;
  await enqueue('db-ops', { kind, triggeredBy }, { jobId, attempts: 1 });
  return { jobId };
}

const excelJobId = (name: string) => `excel-${name}`;
/** Starts making the Excel copy of one backup; pressing twice does not start it twice. */
export async function enqueueBackupExcel(name: string, triggeredBy: string) {
  const old = await queue('db-ops').getJob(excelJobId(name));
  const state = await old?.getState();
  if (old && state !== 'completed' && state !== 'failed') return;
  await old?.remove();
  await enqueue('db-ops', { kind: 'backup_excel', name, triggeredBy }, { jobId: excelJobId(name), attempts: 1 });
}
export async function backupExcelState(name: string): Promise<'working' | 'ready' | 'failed'> {
  const state = await (await queue('db-ops').getJob(excelJobId(name)))?.getState();
  return state === 'completed' ? 'ready' : state === 'failed' || state === undefined || state === 'unknown' ? 'failed' : 'working';
}
