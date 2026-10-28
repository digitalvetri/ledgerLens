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
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface JobData {
  'ingest-media': { firmId: string; captureId: string };
  extract: { firmId: string; captureId: string };
  reconcile: { firmId: string; statementId?: string; clientId: string; periodStart?: string; periodEnd?: string };
  export: { firmId: string; exportId: string };
  'media-cleanup': { firmId?: string };
  'usage-rollup': Record<string, never>;
  'wa-health': Record<string, never>;
  'group-sync': { firmId: string; connectionId: string };
  'export-schedules': Record<string, never>;
  email: { to: string[]; subject: string; html: string; text?: string };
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
  // BullMQ's generic name typing is overly strict for our union; the payload type is enforced by JobData.
  return (queue(name) as Queue).add(name, data, opts);
}

/** Retries for API/network errors only (§8.1): 3 attempts, exponential backoff. */
export const RETRY = { attempts: 3, backoff: { type: 'exponential' as const, delay: 2000 } };
