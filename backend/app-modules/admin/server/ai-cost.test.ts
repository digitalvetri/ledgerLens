/** AI cost is kept by where the file came from, and the page's sums add up. Real database. */
import { randomUUID } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';
import { captures, clientDocuments, clients, closeAppDb, eq, firms, system, withFirm } from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';
import { bumpUsage } from '@ledgerlens/server';
import { aiCost, type AiCostMonth } from '../ai-cost-rows';

afterAll(closeAppDb);

it('keeps Kanakku, WhatsApp and files added in the app apart, also for a page split out of a file', async () => {
  const { firmId } = await makeFirm({ name: 'Cost test' });
  await withFirm(firmId, async (tx) => {
    await tx.update(firms).set({ kind: 'user' }).where(eq(firms.id, firmId));
    const [cl] = await tx.insert(clients).values({ firmId, name: 'x' }).returning({ id: clients.id });
    const cap = async (waMessageId: string) => (await tx.insert(captures).values({ firmId, clientId: cl!.id, waMessageId, messageTs: new Date() }).returning({ id: captures.id }))[0]!.id;
    const doc = async (v: { captureId?: string; parentId?: string }) => (await tx.insert(clientDocuments).values({ firmId, clientId: cl!.id, fileName: 'a.pdf', fileKey: 'k', ...v }).returning({ id: clientDocuments.id }))[0]!.id;
    const [k, w, u] = [await cap(`KANAKKU-${randomUUID()}`), await cap('3EB0ABCDEF'), await cap(`UPLOAD-${randomUUID()}`)];
    await bumpUsage(tx, firmId, { captures: 1, costMicroUsd: 1000 }, { captureId: k });
    await bumpUsage(tx, firmId, { costMicroUsd: 200 }, { documentId: await doc({ parentId: await doc({ captureId: k }) }) });
    await bumpUsage(tx, firmId, { costMicroUsd: 30 }, { captureId: w });
    await bumpUsage(tx, firmId, { costMicroUsd: 4 }, { captureId: u });
    await bumpUsage(tx, firmId, { costMicroUsd: 1 }, { documentId: await doc({}) });
    await bumpUsage(tx, firmId, { costMicroUsd: 2 });
  });
  const r = (await system.adminAiCost()).find((x) => x.firm_id === firmId)!;
  expect([r.kind, r.files, +r.kanakku, +r.whatsapp, +r.app, +r.cost]).toEqual(['user', 1, 1200, 30, 7, 1237]);
});

it('adds up Users, Companies and the total, by month or for all months', () => {
  const m = (firmId: string, kind: 'user' | 'company', period: string | null, total: number): AiCostMonth => ({ firmId, name: firmId, kind, period, files: 1, total });
  const rows = [m('a', 'user', '2026-12', 3), m('a', 'user', '2027-01', 5), m('b', 'user', null, 0), m('c', 'company', '2026-12', 10), m('d', 'company', null, 0)];
  const all = aiCost(rows, '');
  expect([all.allUsers.total, all.allCompanies.total, all.all.total]).toEqual([8, 10, 18]);
  expect([all.users.map((x) => x.firmId), all.companies.map((x) => x.firmId)]).toEqual([['a', 'b'], ['c']]);
  expect(aiCost(rows, '2027-01').all.total).toBe(5);
});
