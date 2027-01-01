import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import * as Sentry from '@sentry/node';
import { Worker, type Job, type Processor } from 'bullmq';
import express from 'express';
import { parseEnv } from '@ledgerlens/config/env';
import { closeAppDb } from '@ledgerlens/db';
import { logger, newRedis, queue, QUEUES, redis, sendEmail, type JobData, type QueueName } from '@ledgerlens/server';
import { processExtract, relinkDuplicates } from './processors/extract';
import { ingestMedia } from './processors/ingest';
import { reconcile } from './processors/reconcile';
import { applyTextEdit, parseTextCapture } from './processors/parse-text';
import { statementIntake } from './processors/statement-intake';
import { processReportPdf } from './processors/report-pdf';
import { runExport } from './processors/export';
import { runLinkSchedules } from './processors/link-schedules';
import { dailyGroupSync, groupSync, mediaCleanup, runSchedules, usageRollup, waHealth, requeueStuckCaptures } from './processors/cron';
import { withFirmSlot } from './fairness';
import { DB_OPS_SCHEDULES, runDbOp, WEEKLY_BACKUP } from './ops';
import { weeklyBackup } from '@ledgerlens/db/backup';
import { backupExcelJob } from './ops/backup-excel';
import { closeOpsDb } from './ops/runs';
import { booksSweep, booksSync } from './processors/books-sync';
import { kanakkuSweep, kanakkuSync } from './processors/kanakku-sync';
import { sortDocument, sortedNotEntered } from './processors/documents';
import { withLock } from './processors/read-once';
import { enterDocument } from './processors/document-entries';
import { recheckPending } from './processors/doc-matching';
import { recordFinalFailure } from './processors/final-failure';
import { pipelineWatch } from './processors/watch';
import { aiAccuracyCheck } from './processors/ai-accuracy';
import { parseConcurrency } from './concurrency';
import { appDb, sql } from '@ledgerlens/db';

process.env.LL_SERVICE = 'worker';
try {
  parseEnv();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
if (process.env.SENTRY_DSN) Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.NODE_ENV });

const workers: Worker[] = [];
// WORKER_CONCURRENCY="extract=12,document-sort=8" raises (or lowers) one queue's jobs at a time without a code change.
const concurrencyOverride = parseConcurrency(process.env.WORKER_CONCURRENCY);
function work<N extends QueueName>(name: N, fn: (job: Job<JobData[N]>, token?: string) => Promise<unknown>, concurrency = 4) {
  concurrency = concurrencyOverride.get(name) ?? concurrency;
  const w = new Worker<JobData[N]>(name, fn as Processor<JobData[N]>, { connection: newRedis(), concurrency, lockDuration: 120_000 });
  w.on('failed', (job, err) => {
    logger.error({ queue: name, jobId: job?.id, attempts: job?.attemptsMade, err: err.message }, 'job failed');
    // No retries left: what it was working on records the failure and the action to take (never left "queued").
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) void recordFinalFailure(name, job.data as Record<string, unknown>, err.message);
    if (process.env.SENTRY_DSN) Sentry.captureException(err, { tags: { queue: name } });
  });
  w.on('completed', (job, result) => logger.debug({ queue: name, jobId: job.id, result }, 'job completed'));
  workers.push(w);
}

work('ingest-media', (j) => ingestMedia(j.data.firmId, j.data.captureId), 8);
work('extract', (j, token) =>
  withFirmSlot(j, token, j.data.firmId, 4, async () => {
    const out = await processExtract(j.data.firmId, j.data.captureId, { forceType: j.data.forceType });
    // "Read again with AI": duplicates of the reading it replaced follow the fresh entry.
    if (j.data.replaces && 'transactionId' in out) await relinkDuplicates(j.data.firmId, j.data.replaces, out.transactionId);
    return out;
  }), 12); // mostly waiting on the AI: 12 at a time, still at most 4 per firm
work('reconcile', (j) => reconcile(j.data.firmId, { clientId: j.data.clientId, statementId: j.data.statementId }), 2);
work('export', (j) => runExport(j.data.firmId, j.data.exportId), 2);
work('report-pdf', (j) => processReportPdf(j.data.firmId, { linkId: j.data.linkId, snapshotId: j.data.snapshotId }), 2);
work('parse-text', (j) => (j.data.editText ? applyTextEdit(j.data.firmId, j.data.captureId, j.data.editText) : parseTextCapture(j.data.firmId, j.data.captureId)), 8);
work('statement-intake', (j, token) => withFirmSlot(j, token, j.data.firmId, 2, () => statementIntake(j.data.firmId, j.data.statementId)), 4);
// The daily scheduler enqueues an empty payload, which fans out to every connected number.
work('group-sync', (j) => (j.data.firmId ? groupSync(j.data.firmId, j.data.connectionId) : dailyGroupSync()), 2);
// Every 10 minutes: WhatsApp health. The stuck-capture retry (a capture whose job was lost is queued again) can read
// files with the firm's AI key, so it runs only when switched on: STUCK_CAPTURE_RETRY=on. Off by default everywhere.
const stuckRetryOn = process.env.STUCK_CAPTURE_RETRY === 'on';
logger.info({ stuckCaptureRetry: stuckRetryOn ? 'on' : 'off' }, 'stuck-capture retry');
work('wa-health', async () => ({ health: await waHealth(), stuck: stuckRetryOn ? await requeueStuckCaptures() : 'off' }), 1);
work('usage-rollup', () => usageRollup(), 1);
work('media-cleanup', (j) => mediaCleanup(j.data.firmId), 1);
work('export-schedules', async () => ({ exports: await runSchedules(), links: await runLinkSchedules() }), 1);
work('email', (j) => sendEmail(j.data), 4);
// Ledger → Books: one at a time, so the same client is never posted twice in parallel.
work('books-sync', (j) => (j.data.firmId && j.data.clientId ? booksSync(j.data.firmId, j.data.clientId) : Promise.resolve({ state: 'nothing' })), 2);
work('books-sweep', (j) => (j.data.firmId && j.data.clientId ? booksSync(j.data.firmId, j.data.clientId, 'books-sweep') : booksSweep()), 1);
// Sorted invoice / bill / note documents are then read into the Ledger (enter: only that step, after a person named the type).
work('document-sort', (j, token) => withFirmSlot(j, token, j.data.firmId, 3, async () => {
  const sorted = j.data.enter ? { status: 'sorted' as const } : await sortDocument(j.data.firmId, j.data.documentId);
  // Resume at the failed step: a retry of a job whose sort finished (but whose entry step failed) goes on to that step.
  const resume = sorted.status === 'skipped' && (await sortedNotEntered(j.data.firmId, j.data.documentId));
  // One entry step per document at a time: two jobs for one file never make its entries twice.
  return sorted.status === 'sorted' || resume ? { sorted, entered: await withLock(`enter:${j.data.documentId}`, 10 * 60_000, () => enterDocument(j.data.firmId, j.data.documentId)) } : sorted;
}), 6);
// A bank statement was read: payment proofs / challans / EMIs that waited for it are matched again.
work('document-recheck', (j) => recheckPending(j.data.firmId, j.data.clientId, enterDocument), 1);
// Backups, restore tests and data checks: one at a time (pg_dump/pg_restore are heavy).
work('kanakku-sync', (j) => (j.data.firmId && j.data.clientId ? kanakkuSync(j.data.firmId, j.data.clientId) : kanakkuSweep()), 2);
work('db-ops', (j) => (j.data.kind === 'backup_excel' ? backupExcelJob(j.data.name!) : runDbOp(j.data.kind, j.data.triggeredBy)), 1);
work('pipeline-watch', async (j) => (j.data.kind === 'accuracy' ? { firms: (await aiAccuracyCheck()).length } : pipelineWatch()), 1);

// Repeatable jobs
await queue('wa-health').upsertJobScheduler('wa-health-10m', { every: 10 * 60_000 }, { name: 'wa-health', data: {} });
await queue('pipeline-watch').upsertJobScheduler('pipeline-watch-15m', { every: 15 * 60_000 }, { name: 'pipeline-watch', data: {} });
await queue('pipeline-watch').upsertJobScheduler('ai-accuracy-monthly', { pattern: '0 3 1 * *', tz: 'UTC' }, { name: 'ai-accuracy', data: { kind: 'accuracy' } });
await queue('kanakku-sync').upsertJobScheduler('kanakku-15m', { every: 15 * 60_000 }, { name: 'kanakku-sync', data: {} });
await queue('usage-rollup').upsertJobScheduler('usage-hourly', { every: 60 * 60_000 }, { name: 'usage-rollup', data: {} });
await queue('export-schedules').upsertJobScheduler('schedules-hourly', { pattern: '5 * * * *' }, { name: 'export-schedules', data: {} });
await queue('media-cleanup').upsertJobScheduler('retention-nightly', { pattern: '30 21 * * *' }, { name: 'media-cleanup', data: {} }); // 03:00 IST
await queue('books-sync').removeJobScheduler('books-sweep-10m'); // moved to its own queue
await queue('books-sweep').upsertJobScheduler('books-sweep-10m', { every: 10 * 60_000 }, { name: 'books-sweep', data: {} });
await queue('group-sync').upsertJobScheduler('groups-daily', { pattern: '0 22 * * *' }, { name: 'daily-group-sync', data: { firmId: '', connectionId: '' } });
await queue('db-ops').removeJobScheduler('db-backup-nightly'); // replaced by the weekly one
if (!weeklyBackup()) await queue('db-ops').removeJobScheduler(WEEKLY_BACKUP.id);
for (const s of weeklyBackup() ? [...DB_OPS_SCHEDULES, WEEKLY_BACKUP] : DB_OPS_SCHEDULES) await queue('db-ops').upsertJobScheduler(s.id, { pattern: s.pattern, tz: 'UTC' }, { name: 'db-ops', data: { kind: s.kind, triggeredBy: 'schedule' }, opts: { attempts: 1 } });

// Bull Board (internal only; the web app proxies it behind super-admin auth at /admin/queues)
const boardPort = Number(process.env.WORKER_ADMIN_PORT ?? 3101);
const serverAdapter = new ExpressAdapter();
serverAdapter.setBasePath('/admin/queues');
createBullBoard({ queues: Object.values(QUEUES).map((q) => new BullMQAdapter(queue(q))), serverAdapter });
const app = express();
app.use('/admin/queues', serverAdapter.getRouter());
// Healthy only when it can reach the database and Redis: a worker that cannot do either is restarted.
app.get('/health', async (_req, res) => {
  const checks: Record<string, string> = {};
  try { await appDb().execute(sql`select 1`); checks.db = 'ok'; } catch { checks.db = 'fail'; }
  try { checks.redis = (await redis().ping()) === 'PONG' ? 'ok' : 'fail'; } catch { checks.redis = 'fail'; }
  const ok = Object.values(checks).every((v) => v === 'ok');
  res.status(ok ? 200 : 503).json({ ok, checks, version: process.env.APP_VERSION ?? 'dev', workers: workers.filter((w) => w.isRunning()).length, rss: process.memoryUsage().rss });
});
const server = app.listen(boardPort, process.env.WORKER_ADMIN_HOST ?? '127.0.0.1', () => logger.info({ port: boardPort }, 'worker admin listening'));

logger.info({ queues: workers.map((w) => w.name) }, 'worker started');

async function shutdown(sig: string) {
  logger.info({ sig }, 'shutting down');
  server.close();
  await Promise.allSettled(workers.map((w) => w.close()));
  await closeAppDb();
  await closeOpsDb();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
