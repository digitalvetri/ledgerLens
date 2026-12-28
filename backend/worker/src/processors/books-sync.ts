import { system } from '@ledgerlens/db';
import { randomUUID } from 'node:crypto';
import { enqueue, publish, redis } from '@ledgerlens/server';

/**
 * Ledger → Books (the sync lives in the Data entry module: app-modules/data-entry/server/autoBooks.ts).
 * Loaded by a computed path so the worker's stricter compiler settings don't re-check the ported AuditOS code,
 * which the modules package checks with its own settings.
 */
interface AutoBooks {
  syncClientToBooks(firmId: string, clientId: string): Promise<{ state: string; companyId?: string; posted: number; linked: number; failed: number; cancelled: number; held?: number; bankLines?: number }>;
  clientsNeedingBooksSync(firmId: string): Promise<string[]>;
}
const MODULE = '@ledgerlens/modules/data-entry/server/autoBooks';
let loaded: Promise<AutoBooks> | null = null;
const autoBooks = () => (loaded ??= import(MODULE) as Promise<AutoBooks>);

/**
 * Ledger → Books for one client. The upload queue and the sweep queue run side by side, so a per-client Redis lock
 * keeps the same client from being posted twice at once; a job that finds the client busy comes back in 20 s.
 */
export async function booksSync(firmId: string, clientId: string, from: 'books-sync' | 'books-sweep' = 'books-sync') {
  const key = `books-lock:${clientId}`;
  const token = randomUUID();
  if ((await redis().set(key, token, 'PX', 15 * 60_000, 'NX')) !== 'OK') {
    await enqueue(from, { firmId, clientId }, { jobId: `${from}-busy-${clientId}-${Math.floor(Date.now() / 20_000)}`, delay: 20_000 });
    return { state: 'busy' };
  }
  try {
    const r = await (await autoBooks()).syncClientToBooks(firmId, clientId);
    // Open Books / Ledger pages refresh themselves (no manual reload); new statement lines alone change Bank check too.
    if (r.posted || r.linked || r.cancelled || r.failed || r.held || r.bankLines) {
      await publish(firmId, { type: 'books', clientId, companyId: r.companyId, posted: r.posted + r.linked, cancelled: r.cancelled, failed: r.failed }).catch(() => {});
      // New entries may be what an earlier GST / TDS paper or payment list was waiting for: those are checked again
      // (one job per client per half minute; only papers whose Ledger changed since their last check). A sync that only
      // failed again brought nothing new: checking for it would sync again, fail again, and never end. (A question put to Review is asked once; an asset register may answer it.)
      if (r.posted || r.linked || r.cancelled || r.held) await enqueue('document-recheck', { firmId, clientId }, { jobId: `recheck-${clientId}-${Math.floor(Date.now() / 30_000)}`, delay: 10_000 }).catch(() => {});
    }
    return r;
  } finally {
    if ((await redis().get(key)) === token) await redis().del(key);
  }
}

/**
 * Safety net every 10 minutes: any client with a Ledger entry not in Books yet (or failed, or that left the Ledger).
 * Queues one job per client on the sweep queue; new uploads use their own queue and never wait behind this.
 */
export async function booksSweep() {
  const m = await autoBooks();
  const bucket = Math.floor(Date.now() / 600_000);
  let clients = 0;
  for (const firmId of await system.listFirmIds()) {
    for (const clientId of await m.clientsNeedingBooksSync(firmId)) {
      clients++;
      await enqueue('books-sweep', { firmId, clientId }, { jobId: `books-sweep-${clientId}-${bucket}`, attempts: 1 });
    }
  }
  return { clients };
}
