/** Gate 9.4 — retention job deletes images older than the firm's setting (before/after object counts). */
import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { captures, closeAppDb, eq, firms, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { countObjects, keys, putObject } from '@ledgerlens/server';
import { mediaCleanup } from './processors/cron';

afterAll(() => closeAppDb());

describe('retention', () => {
  it('deletes screenshots older than retention_months, keeps ledger rows and newer images', async () => {
    const { firmId } = await makeFirm();
    const g = await makeGroup(firmId);
    await withFirm(firmId, async (tx) => {
      const [f] = await tx.select().from(firms).where(eq(firms.id, firmId));
      await tx.update(firms).set({ settings: { ...f!.settings, retention_months: 6 } }).where(eq(firms.id, firmId));
    });
    const ages = [8, 7, 7, 2, 0]; // months old
    for (const m of ages) {
      const ts = new Date(Date.now() - m * 31 * 86_400_000);
      const id = randomUUID();
      const imageKey = keys.capture(firmId, g.clientId, ts, id, 'jpg');
      const originalKey = keys.original(firmId, g.clientId, ts, id, 'png');
      await putObject(imageKey, Buffer.from('jpg'), 'image/jpeg');
      await putObject(originalKey, Buffer.from('png'), 'image/png');
      await withFirm(firmId, async (tx) => {
        await tx.insert(captures).values({ id, firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: id, messageTs: ts, imageKey, originalKey, status: 'extracted' });
        await tx.insert(transactions).values({ firmId, clientId: g.clientId, captureId: id, shortId: id.slice(0, 8), amountPaise: 1000, reviewState: 'auto_approved' });
      });
    }
    const before = await countObjects(`${firmId}/`);
    const r = await mediaCleanup(firmId);
    const after = await countObjects(`${firmId}/`);
    const ledgerRows = (await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions))).length;
    console.log(`retention 6 months: objects before=${before} after=${after}; captures with deleted images=${r.deleted}; ledger rows kept=${ledgerRows}`);
    expect(before).toBe(10);
    expect(r.deleted).toBe(3);
    expect(after).toBe(4);
    expect(ledgerRows).toBe(5);
  });
});
