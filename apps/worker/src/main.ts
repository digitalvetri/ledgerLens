import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import * as Sentry from '@sentry/node';
import { Worker, type Job, type Processor } from 'bullmq';
import express from 'express';
import { parseEnv } from '@ledgerlens/config/env';
import { closeAppDb } from '@ledgerlens/db';
import { logger, newRedis, queue, QUEUES, sendEmail, type JobData, type QueueName } from '@ledgerlens/server';
import { processExtract } from './processors/extract';
import { ingestMedia } from './processors/ingest';
import { reconcile } from './processors/reconcile';
import { runExport } from './processors/export';
import { dailyGroupSync, groupSync, mediaCleanup, runSchedules, usageRollup, waHealth } from './processors/cron';
import { withFirmSlot } from './fairness';

process.env.LL_SERVICE = 'worker';
try {
  parseEnv();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
if (process.env.SENTRY_DSN) Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.NODE_ENV });

const workers: Worker[] = [];
function work<N extends QueueName>(name: N, fn: (job: Job<JobData[N]>, token?: string) => Promise<unknown>, concurrency = 4) {
  const w = new Worker<JobData[N]>(name, fn as Processor<JobData[N]>, { connection: newRedis(), concurrency, lockDuration: 120_000 });
  w.on('failed', (job, err) => {
    logger.error({ queue: name, jobId: job?.id, attempts: job?.attemptsMade, err: err.message }, 'job failed');
    if (process.env.SENTRY_DSN) Sentry.captureException(err, { tags: { queue: name } });
  });
  w.on('completed', (job, result) => logger.debug({ queue: name, jobId: job.id, result }, 'job completed'));
  workers.push(w);
}

work('ingest-media', (j) => ingestMedia(j.data.firmId, j.data.captureId), 8);
work('extract', (j, token) => withFirmSlot(j, token, j.data.firmId, 4, () => processExtract(j.data.firmId, j.data.captureId)), 8);
work('reconcile', (j) => reconcile(j.data.firmId, { clientId: j.data.clientId, statementId: j.data.statementId }), 2);
work('export', (j) => runExport(j.data.firmId, j.data.exportId), 2);
// The daily scheduler enqueues an empty payload, which fans out to every connected number.
work('group-sync', (j) => (j.data.firmId ? groupSync(j.data.firmId, j.data.connectionId) : dailyGroupSync()), 2);
work('wa-health', () => waHealth(), 1);
work('usage-rollup', () => usageRollup(), 1);
work('media-cleanup', (j) => mediaCleanup(j.data.firmId), 1);
work('export-schedules', () => runSchedules(), 1);
work('email', (j) => sendEmail(j.data), 4);

// Repeatable jobs
await queue('wa-health').upsertJobScheduler('wa-health-10m', { every: 10 * 60_000 }, { name: 'wa-health', data: {} });
await queue('usage-rollup').upsertJobScheduler('usage-hourly', { every: 60 * 60_000 }, { name: 'usage-rollup', data: {} });
await queue('export-schedules').upsertJobScheduler('schedules-hourly', { pattern: '5 * * * *' }, { name: 'export-schedules', data: {} });
await queue('media-cleanup').upsertJobScheduler('retention-nightly', { pattern: '30 21 * * *' }, { name: 'media-cleanup', data: {} }); // 03:00 IST
await queue('group-sync').upsertJobScheduler('groups-daily', { pattern: '0 22 * * *' }, { name: 'daily-group-sync', data: { firmId: '', connectionId: '' } });

// Bull Board (internal only; the web app proxies it behind super-admin auth at /admin/queues)
const boardPort = Number(process.env.WORKER_ADMIN_PORT ?? 3101);
const serverAdapter = new ExpressAdapter();
serverAdapter.setBasePath('/admin/queues');
createBullBoard({ queues: Object.values(QUEUES).map((q) => new BullMQAdapter(queue(q))), serverAdapter });
const app = express();
app.use('/admin/queues', serverAdapter.getRouter());
app.get('/health', (_req, res) => {
  res.json({ ok: true, rss: process.memoryUsage().rss });
});
const server = app.listen(boardPort, process.env.WORKER_ADMIN_HOST ?? '127.0.0.1', () => logger.info({ port: boardPort }, 'worker admin listening'));

logger.info({ queues: workers.map((w) => w.name) }, 'worker started');

async function shutdown(sig: string) {
  logger.info({ sig }, 'shutting down');
  server.close();
  await Promise.allSettled(workers.map((w) => w.close()));
  await closeAppDb();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
