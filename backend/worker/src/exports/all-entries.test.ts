/** Exports count every entry of the group's client: WhatsApp messages and entries made from files (bills, statements). */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { clientGroups, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { groupActivityCounts, loadGroupExportData } from '@ledgerlens/server/export-data';

let firmId = '';
beforeAll(async () => { ({ firmId } = await makeFirm()); });
afterAll(() => closeAppDb());

it('an entry made from a file is exported once, in the client\'s first group', async () => {
  const { clientId, groupId } = await makeGroup(firmId, { clientName: 'File Client' });
  // A second, newer group of the same client: the file entry must not appear twice.
  const [first] = await withFirm(firmId, (tx) => tx.select({ conn: clientGroups.waConnectionId }).from(clientGroups).where(eq(clientGroups.id, groupId)));
  const [second] = await withFirm(firmId, (tx) => tx.insert(clientGroups).values({ firmId, clientId, groupJid: `${randomUUID()}@g.us`, groupName: 'File Client 2', shortId: randomUUID().slice(0, 4), waConnectionId: first!.conn, createdAt: new Date(Date.now() + 60_000) } as never).returning());
  await withFirm(firmId, (tx) => tx.insert(transactions).values({
    firmId, clientId, shortId: randomUUID().slice(0, 8), amountPaise: 250_000, direction: 'outflow', partyName: 'Ravi Traders', narration: 'Yarn bill',
    txnAt: new Date('2026-11-10T06:00:00Z'), reviewState: 'approved', source: 'manual',
  } as never));
  const counts = await withFirm(firmId, (tx) => groupActivityCounts(tx, firmId, '2026-11'));
  expect(counts.find((g) => g.groupId === groupId)).toMatchObject({ rows: 1, totalOutPaise: 250_000 });
  expect(counts.find((g) => g.groupId === second!.id)?.rows ?? 0).toBe(0);
  const data = await withFirm(firmId, (tx) => loadGroupExportData(tx, { firmId, groupId, period: '2026-11' }));
  expect(data.rows).toHaveLength(1);
  expect(data.rows[0]).toMatchObject({ payeeName: 'Ravi Traders', remarks: 'Yarn bill', senderName: 'Manual', groupName: expect.any(String) });
});
