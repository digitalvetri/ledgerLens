/**
 * Pipeline watch (every 15 minutes, no AI): every WhatsApp message and upload ends somewhere — the Ledger, Review,
 * Documents, or "failed" with a reason. Nothing may sit unseen in a working state:
 * - a file still "reading" after STUCK_ALERT_MS → platform admins are emailed;
 * - a WhatsApp capture still not finished after STUCK_FAIL_MS → marked failed with the reason ("Read again" restarts it);
 * - jobs waiting too long, or many failures in the last hour → platform admins are emailed.
 * Each kind of alert is sent at most once per ALERT_EVERY_MS, so a lasting problem is not an email every 15 minutes.
 */
import { and, bankStatements, captures, clientDocuments, eq, inArray, lt, sql, system, withFirm } from '@ledgerlens/db';
import { logger, QUEUES, queue, redis, type QueueName } from '@ledgerlens/server';
import { alertAdmins } from '../ops/runs';

export const STUCK_ALERT_MS = 2 * 3_600_000;
export const STUCK_FAIL_MS = 24 * 3_600_000;
export const ALERT_EVERY_MS = 6 * 3_600_000;
/** A queue is behind when its oldest waiting job has waited this long, or this many jobs are waiting. */
export const WAIT_ALERT_MS = 30 * 60_000;
export const WAIT_ALERT_COUNT = 500;
/** Final failures in the last hour that make an alert (one bad file is not an alert; a broken step is). */
export const FAILED_ALERT_COUNT = 10;

/** Scheduled and once-a-day queues: their jobs wait by design. */
const SLOW_BY_DESIGN = new Set<QueueName>(['db-ops', 'media-cleanup', 'usage-rollup', 'export-schedules', 'group-sync', 'books-sweep']);

export interface QueueState {
  name: QueueName;
  waiting: number;
  oldestWaitMs: number;
  failedLastHour: number;
}

export interface StuckCounts {
  captures: number;
  documents: number;
  statements: number;
  capturesFailed: number;
}

/** The problems to report, in words (empty: all is well). Pure, so it is tested without Redis or a database. */
export function watchProblems(stuck: StuckCounts, queues: QueueState[]): { code: string; line: string }[] {
  const out: { code: string; line: string }[] = [];
  const hrs = STUCK_ALERT_MS / 3_600_000;
  if (stuck.captures) out.push({ code: 'stuck-captures', line: `${stuck.captures} WhatsApp message(s) / upload(s) still being read after ${hrs} hours` });
  if (stuck.documents) out.push({ code: 'stuck-documents', line: `${stuck.documents} document(s) still being sorted after ${hrs} hours` });
  if (stuck.statements) out.push({ code: 'stuck-statements', line: `${stuck.statements} bank statement(s) still being read after ${hrs} hours` });
  if (stuck.capturesFailed) out.push({ code: 'stuck-failed', line: `${stuck.capturesFailed} WhatsApp message(s) did not finish in 24 hours and were marked failed ("Read again" restarts them)` });
  for (const q of queues) {
    if (SLOW_BY_DESIGN.has(q.name)) continue;
    if (q.oldestWaitMs >= WAIT_ALERT_MS || q.waiting >= WAIT_ALERT_COUNT)
      out.push({ code: `queue-behind:${q.name}`, line: `Queue "${q.name}": ${q.waiting} job(s) waiting, the oldest for ${Math.round(q.oldestWaitMs / 60_000)} min` });
  }
  for (const q of queues)
    if (q.failedLastHour >= FAILED_ALERT_COUNT) out.push({ code: `queue-failing:${q.name}`, line: `Queue "${q.name}": ${q.failedLastHour} job(s) failed in the last hour` });
  return out;
}

export async function queueStates(now = Date.now()): Promise<QueueState[]> {
  const out: QueueState[] = [];
  for (const name of Object.values(QUEUES)) {
    const q = queue(name);
    const counts = await q.getJobCounts('waiting', 'prioritized');
    const [oldest] = await q.getJobs(['wait', 'prioritized'], 0, 0, true);
    const failed = await q.getJobs(['failed'], 0, 199, false);
    out.push({
      name,
      waiting: (counts.waiting ?? 0) + (counts.prioritized ?? 0),
      oldestWaitMs: oldest ? Math.max(0, now - oldest.timestamp) : 0,
      failedLastHour: failed.filter((j) => (j.finishedOn ?? 0) >= now - 3_600_000).length,
    });
  }
  return out;
}

const NOT_DONE = ['received', 'queued', 'processing'] as const;

/** Counts what is stuck in every firm; captures stuck past STUCK_FAIL_MS are marked failed with the reason. */
export async function stuckCounts(now = new Date(), firmIds?: string[]): Promise<StuckCounts> {
  const alertBefore = new Date(now.getTime() - STUCK_ALERT_MS);
  const failBefore = new Date(now.getTime() - STUCK_FAIL_MS);
  const total: StuckCounts = { captures: 0, documents: 0, statements: 0, capturesFailed: 0 };
  for (const firmId of firmIds ?? (await system.listFirmIds())) {
    const r = await withFirm(firmId, async (tx) => {
      const failed = await tx
        .update(captures)
        .set({ status: 'failed', error: 'Reading did not finish within 24 hours — use "Read again"' })
        .where(and(eq(captures.firmId, firmId), inArray(captures.status, [...NOT_DONE]), lt(captures.updatedAt, failBefore)))
        .returning({ id: captures.id });
      const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(captures)
        .where(and(eq(captures.firmId, firmId), inArray(captures.status, [...NOT_DONE]), lt(captures.updatedAt, alertBefore)));
      const [d] = await tx.select({ n: sql<number>`count(*)::int` }).from(clientDocuments)
        .where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.status, 'reading'), lt(clientDocuments.updatedAt, alertBefore)));
      const [s] = await tx.select({ n: sql<number>`count(*)::int` }).from(bankStatements)
        .where(and(eq(bankStatements.firmId, firmId), inArray(bankStatements.parseStatus, ['queued', 'extracting']), lt(bankStatements.updatedAt, alertBefore)));
      return { captures: c?.n ?? 0, documents: d?.n ?? 0, statements: s?.n ?? 0, capturesFailed: failed.length };
    });
    if (r.capturesFailed) logger.warn({ firmId, failed: r.capturesFailed }, 'watch: captures stuck for 24 hours marked failed');
    total.captures += r.captures;
    total.documents += r.documents;
    total.statements += r.statements;
    total.capturesFailed += r.capturesFailed;
  }
  return total;
}

/** Problems not alerted within ALERT_EVERY_MS (Redis remembers what was sent). */
async function notAlertedYet(problems: { code: string; line: string }[]) {
  const fresh: { code: string; line: string }[] = [];
  for (const p of problems) {
    const set = await redis().set(`ll:watch:alerted:${p.code}`, '1', 'PX', ALERT_EVERY_MS, 'NX');
    if (set === 'OK') fresh.push(p);
  }
  return fresh;
}

export async function pipelineWatch(now = new Date()) {
  const stuck = await stuckCounts(now);
  const queues = await queueStates(now.getTime());
  const problems = watchProblems(stuck, queues);
  if (problems.length) logger.warn({ problems: problems.map((p) => p.line) }, 'pipeline watch: problems');
  const fresh = await notAlertedYet(problems);
  if (fresh.length)
    await alertAdmins('Processing needs attention', 'The pipeline watch found work that is stuck, waiting too long, or failing:', fresh.map((p) => p.line));
  return { stuck, problems: problems.length, alerted: fresh.length };
}
