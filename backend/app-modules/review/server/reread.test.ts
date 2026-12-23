/** Review → "Read again with AI": an unsure reading nobody has built on goes back through extraction; anything else is refused. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { auditLog, captures, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { insertEntry } from '@ledgerlens/server';
import type { FirmContext } from '../../shared/server/context';

const queued: unknown[] = [];
vi.mock('@ledgerlens/server', async (orig) => ({ ...(await orig<typeof import('@ledgerlens/server')>()), enqueue: async (...a: unknown[]) => void queued.push(a) }));
const { rereadTransaction } = await import('./reread');

let firmId: string;
let ownerId: string;
let G: Awaited<ReturnType<typeof makeGroup>>;
const ctx = () =>
  ({ firmId, user: { id: ownerId }, role: 'owner', db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(firmId, fn, { userId: ownerId }), can: () => true }) as unknown as FirmContext;

async function reading(reviewState: 'needs_review' | 'approved', extra: { duplicateOf?: string } = {}) {
  return withFirm(firmId, async (tx) => {
    const [cap] = await tx
      .insert(captures)
      .values({ firmId, clientId: G.clientId, clientGroupId: G.groupId, waMessageId: `RR${randomUUID().slice(0, 12)}`, messageTs: new Date(), status: 'extracted', kind: 'image', imageKey: `t/${randomUUID()}.jpg` })
      .returning({ id: captures.id });
    const id = await insertEntry(
      tx,
      { firmId, clientId: G.clientId, clientGroupId: G.groupId, captureId: cap!.id, source: 'screenshot', amountPaise: 1_560_000, txnAt: new Date(), direction: 'outflow', reviewState, payMode: 'upi', utr: String(Math.floor(1e10 + Math.random() * 9e10)) },
      { captureId: cap!.id, kind: 'screenshot' },
    );
    if (extra.duplicateOf) await tx.update(transactions).set({ duplicateOf: extra.duplicateOf, reviewState: 'duplicate' }).where(eq(transactions.id, id));
    return { id, captureId: cap!.id };
  });
}

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
  G = await makeGroup(firmId, { clientName: 'Reread Co', name: 'RR – Accounts' });
});
afterAll(() => closeAppDb());

describe('Read again with AI', () => {
  it('drops the unsure reading, queues the capture for extraction and audits it', async () => {
    const r = await reading('needs_review');
    await expect(rereadTransaction(ctx(), r.id)).resolves.toEqual({ captureId: r.captureId });
    await withFirm(firmId, async (tx) => {
      expect(await tx.select().from(transactions).where(eq(transactions.id, r.id))).toHaveLength(0);
      expect((await tx.select({ s: captures.status }).from(captures).where(eq(captures.id, r.captureId)))[0]!.s).toBe('queued');
      expect((await tx.select().from(auditLog).where(eq(auditLog.entityId, r.captureId))).map((a) => a.action)).toContain('transaction.reread');
    });
    expect((queued.at(-1) as unknown[]).slice(0, 2)).toEqual(['extract', { firmId, captureId: r.captureId, replaces: r.id }]);
  });

  it('reads the caption again too, but keeps the reading of a caption linked from another message', async () => {
    for (const captionSource of [null, { from: 'x' }]) {
      const r = await reading('needs_review');
      await withFirm(firmId, (tx) => tx.update(captures).set({ caption: 'Purchased in store', captionIntent: { v: 2, text: 'old' }, captionSource }).where(eq(captures.id, r.captureId)));
      await rereadTransaction(ctx(), r.id);
      const [c] = await withFirm(firmId, (tx) => tx.select({ i: captures.captionIntent }).from(captures).where(eq(captures.id, r.captureId)));
      expect(c!.i).toEqual(captionSource ? { v: 2, text: 'old' } : null);
    }
  });

  it('refuses an approved entry; an entry with duplicate copies is read again and says which entry it replaces', async () => {
    const approved = await reading('approved');
    await expect(rereadTransaction(ctx(), approved.id)).rejects.toThrow(/waiting in Review/);
    const orig = await reading('needs_review');
    await reading('needs_review', { duplicateOf: orig.id });
    await expect(rereadTransaction(ctx(), orig.id)).resolves.toEqual({ captureId: orig.captureId });
    expect((queued.at(-1) as unknown[])[1]).toEqual({ firmId, captureId: orig.captureId, replaces: orig.id });
  });
});
