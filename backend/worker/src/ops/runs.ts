/** ops_runs bookkeeping + admin alerts for the db-ops jobs. Owner connection only (the app role cannot see ops_runs). */
import { createDb, eq, opsRuns, type Db } from '@ledgerlens/db';
import { redact } from '@ledgerlens/db/backup';
import { logger, sendEmail } from '@ledgerlens/server';
import { platformAdminEmails, type OpsKind } from '@ledgerlens/server/db-health';
import { emails } from '@ledgerlens/server/emails';

let pool: ReturnType<typeof createDb> | undefined;
/** Owner-role pool for ops work. Long statement timeout: nightly checks scan whole tables. */
export function opsDb(): Db {
  if (!pool) {
    const url = process.env.DATABASE_ADMIN_URL;
    if (!url) throw new Error('DATABASE_ADMIN_URL is not set');
    pool = createDb(url, { max: 2, statementTimeoutMs: 15 * 60_000, appName: 'ledgerlens-ops' });
  }
  return pool.db;
}
export async function closeOpsDb() {
  await pool?.close();
  pool = undefined;
}

export async function startRun(kind: OpsKind, triggeredBy?: string | null, db: Db = opsDb()) {
  const [r] = await db.insert(opsRuns).values({ kind, status: 'running', triggeredBy: triggeredBy ?? 'schedule' }).returning();
  return r!;
}

export async function finishRun(id: string, p: { status: 'ok' | 'warning' | 'failed'; details?: Record<string, unknown>; error?: string | null }, db: Db = opsDb()) {
  const [r] = await db
    .update(opsRuns)
    .set({ status: p.status, finishedAt: new Date(), details: p.details ?? {}, error: p.error ? redact(p.error).slice(0, 2000) : null })
    .where(eq(opsRuns.id, id))
    .returning();
  return r!;
}

const appUrl = () => process.env.APP_URL ?? 'http://localhost:3000';

/** Emails every platform admin. Never throws — a broken mail setup must not hide the original problem. */
export async function alertAdmins(title: string, intro: string, lines: string[], db: Db = opsDb()) {
  try {
    const to = await platformAdminEmails(db);
    if (!to.length) {
      logger.warn({ title }, 'db-ops alert: no platform admins to email');
      return { sent: 0 };
    }
    const m = await emails.dbAlert({ title, intro, lines: lines.map((l) => redact(l)), url: `${appUrl()}/admin/system` });
    await sendEmail({ to, ...m });
    return { sent: to.length };
  } catch (e) {
    logger.error({ err: redact((e as Error).message), title }, 'db-ops alert email failed');
    return { sent: 0 };
  }
}
