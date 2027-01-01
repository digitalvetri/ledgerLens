import { Queue, type JobsOptions } from 'bullmq';
import { redis } from './redis';

export const QUEUES = {
  ingest: 'ingest-media',
  extract: 'extract',
  reconcile: 'reconcile',
  export: 'export',
  mediaCleanup: 'media-cleanup',
  usageRollup: 'usage-rollup',
  waHealth: 'wa-health',
  groupSync: 'group-sync',
  schedules: 'export-schedules',
  email: 'email',
  parseText: 'parse-text',
  statementIntake: 'statement-intake',
  reportPdf: 'report-pdf',
  dbOps: 'db-ops',
  booksSync: 'books-sync',
  booksSweep: 'books-sweep',
  documentSort: 'document-sort',
  documentRecheck: 'document-recheck',
  pipelineWatch: 'pipeline-watch',
  kanakkuSync: 'kanakku-sync',
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface JobData {
  'ingest-media': { firmId: string; captureId: string };
  /** replaces: "Read again with AI" removed this entry; its duplicate copies follow the fresh one. */
  extract: { firmId: string; captureId: string; forceType?: 'bill'; replaces?: string };
  reconcile: { firmId: string; statementId?: string; clientId: string; periodStart?: string; periodEnd?: string; from?: string; to?: string; accountIds?: string[]; reason?: string };
  export: { firmId: string; exportId: string };
  'media-cleanup': { firmId?: string };
  'usage-rollup': Record<string, never>;
  'wa-health': Record<string, never>;
  'group-sync': { firmId: string; connectionId: string };
  'export-schedules': Record<string, never>;
  email: { to: string[]; subject: string; html: string; text?: string };
  /** `editText`: the sender edited the message; its entry is read again from this text. */
  'parse-text': { firmId: string; captureId: string; editText?: string };
  'statement-intake': { firmId: string; statementId: string };
  'report-pdf': { firmId: string; linkId?: string; snapshotId?: string; requestedBy?: string };
  'db-ops': { kind: 'backup' | 'restore_test' | 'health_check' | 'backup_excel'; triggeredBy?: string; /** backup_excel: the backup file to open. */ name?: string };
  /** Ledger → Books for one client; no clientId = the sweep over every firm and client. */
  'books-sync': { firmId?: string; clientId?: string; reason?: string };
  /** The 10-minute safety net (no clientId = find the clients), on its own queue so it never delays a new upload. */
  'books-sweep': { firmId?: string; clientId?: string };
  /** enter: skip sorting, only read the (already sorted) document's invoices into the Ledger */
  'document-sort': { firmId: string; documentId: string; enter?: boolean };
  'document-recheck': { firmId: string; clientId: string };
  /** One business's Kanakku data; no clientId = every business that is due (every 15 minutes). */
  'kanakku-sync': { firmId?: string; clientId?: string };
  /** Every 15 minutes: stuck work, long queues and failure spikes are reported to platform admins. */
  /** kind 'accuracy': the monthly AI reading accuracy check, measured from people's corrections. */
  'pipeline-watch': { kind?: 'accuracy' };
}

const g = globalThis as unknown as { __llQueues?: Map<string, Queue> };
export function queue<N extends QueueName>(name: N): Queue<JobData[N]> {
  g.__llQueues ??= new Map();
  let q = g.__llQueues.get(name);
  if (!q) {
    q = new Queue(name, {
      connection: redis(),
      defaultJobOptions: { removeOnComplete: { count: 2000, age: 7 * 86400 }, removeOnFail: { count: 5000 } },
    });
    g.__llQueues.set(name, q);
  }
  return q as unknown as Queue<JobData[N]>;
}

export async function enqueue<N extends QueueName>(name: N, data: JobData[N], opts: JobsOptions = {}) {
  // Seed scripts run every step themselves; a running worker must not race them for the same jobs.
  if (process.env.LL_INLINE_PIPELINE === '1') return null;
  // BullMQ's generic name typing is overly strict for our union; the payload type is enforced by JobData.
  return (queue(name) as Queue).add(name, data, opts);
}

/** Retries for API/network errors only (§8.1): 3 attempts, exponential backoff. */
export const RETRY = { attempts: 3, backoff: { type: 'exponential' as const, delay: 2000 } };

/** Jobs that failed in the last 24 hours: old failures say nothing about today. (The failed set is ordered by the time of the failure.) */
export async function failedLastDay(name: QueueName, now = Date.now()): Promise<number> {
  return redis().zcount(queue(name).toKey('failed'), now - 86_400_000, '+inf');
}
