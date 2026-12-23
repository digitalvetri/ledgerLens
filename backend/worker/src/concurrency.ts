import { QUEUES, type QueueName } from '@ledgerlens/server';

const NAMES = new Set<string>(Object.values(QUEUES));

/** "extract=12, document-sort=8" → per-queue jobs at a time (unknown queues and bad numbers are ignored; 1–64). */
export function parseConcurrency(raw: string | undefined): Map<QueueName, number> {
  const out = new Map<QueueName, number>();
  for (const part of (raw ?? '').split(',')) {
    const [k, v] = part.split('=').map((x) => x.trim());
    const n = Number(v);
    if (k && NAMES.has(k) && Number.isInteger(n) && n >= 1 && n <= 64) out.set(k as QueueName, n);
  }
  return out;
}
