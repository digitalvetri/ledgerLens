/**
 * One document, one paid AI read. Every successful AI read of a file (its sort, its invoices, its facts) is saved in
 * document_reads under the client and the file's content hash, so a retry, a worker restart, "Try again", a re-run of
 * the entry step, the same file uploaded again under another name, or sent on WhatsApp and uploaded too — all reuse it.
 * Only a successful read is saved (a failure throws and saves nothing), and a saved read is never replaced.
 * Two jobs reading the same file at once wait on one (Redis) lock, so the second one reuses the first one's read.
 */
import { randomUUID } from 'node:crypto';
import { and, documentReads, eq, withFirm } from '@ledgerlens/db';
import { redis } from '@ledgerlens/server';

export interface ReadKey { firmId: string; clientId: string; sha256: string | null; kind: string }

/** Reads that were paid for / reused in this process (tests and the acceptance report count them). */
export const readCounts = { paid: 0, reused: 0 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs fn while holding a Redis lock on key, across every worker process and without holding a database connection
 * (an AI read can take a minute). A second caller waits; after ttlMs a crashed holder's lock expires by itself.
 */
export async function withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const r = redis();
  const k = `ll:lock:${key}`;
  const token = randomUUID();
  const until = Date.now() + ttlMs;
  while (!(await r.set(k, token, 'PX', ttlMs, 'NX'))) {
    if (Date.now() > until) break; // the holder is gone without releasing: go on
    await sleep(250);
  }
  try {
    return await fn();
  } finally {
    await r.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0", 1, k, token).catch(() => undefined);
  }
}

async function saved<T>(k: ReadKey): Promise<T | undefined> {
  const [r] = await withFirm(k.firmId, (tx) => tx.select({ result: documentReads.result }).from(documentReads)
    .where(and(eq(documentReads.clientId, k.clientId), eq(documentReads.sha256, k.sha256!), eq(documentReads.kind, k.kind))));
  return r ? (r.result as T) : undefined;
}

/**
 * The saved read of this file, or a fresh one from `read` (then saved). A reused read carries costMicroUsd 0, so
 * usage is never counted twice. Without a content hash the file is simply read.
 */
export async function readOnce<T extends { costMicroUsd?: number; model?: string }>(k: ReadKey, read: () => Promise<T>): Promise<T & { reused?: boolean }> {
  if (!k.sha256) return read();
  return withLock(`read:${k.firmId}:${k.clientId}:${k.sha256}:${k.kind}`, 5 * 60_000, async () => {
    const got = await saved<T>(k);
    if (got) {
      readCounts.reused++;
      return { ...got, costMicroUsd: 0, reused: true };
    }
    const fresh = await read();
    readCounts.paid++;
    await withFirm(k.firmId, (tx) => tx.insert(documentReads).values({
      firmId: k.firmId, clientId: k.clientId, sha256: k.sha256!, kind: k.kind, model: fresh.model ?? null,
      costMicroUsd: fresh.costMicroUsd ?? 0, result: fresh as unknown as Record<string, unknown>,
    }).onConflictDoNothing());
    return fresh;
  });
}
