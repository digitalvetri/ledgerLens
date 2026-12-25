/** User login: a proof deleted is gone with everything that came from it — lines, entries, vouchers, the opening balance (real Postgres; no AI). */
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, bankAccounts, bankLines, bankStatements, captures, closeAppDb, deBankStatementLines, deLedgers, deVouchers, eq, firms, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { insertEntry } from '@ledgerlens/server';
import { booksSync } from './processors/books-sync';
import { reconcile } from './processors/reconcile';

vi.mock('server-only', () => ({}));
const held = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('@ledgerlens/modules/shared/server/context', async (real) => ({ ...(await real<object>()), apiFirm: async () => held.ctx }));

/* eslint-disable @typescript-eslint/no-explicit-any -- app modules are loaded at run time */
const MODULES = '@ledgerlens/modules', DE = `${MODULES}/data-entry/server`;
let firmId = '', ownerId = '', bank = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
const P = (r: number) => Math.round(r * 100);

afterAll(() => closeAppDb());
beforeEach(async () => {
  ({ firmId, ownerId } = await makeFirm()); // a payment number is used once per firm
  g = await makeGroup(firmId, { clientName: `Flow ${randomUUID().slice(0, 6)}` });
  bank = await withFirm(firmId, async (tx) => (await tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, kind: 'bank', bankName: 'HDFC Bank', accountMasked: 'XX4321', last4: '4321', openingBalancePaise: 0 }).returning())[0]!.id);
});

const ctx = () => ({
  firmId, user: { id: ownerId, name: 'Owner', email: 'o@test.local' }, role: 'owner', firm: { settings: { max_amount_paise: 10_000_000_000 } },
  db: (fn: any) => withFirm(firmId, fn, { userId: ownerId }), can: () => true,
});
const run = async () => { await reconcile(firmId, { clientId: g.clientId }); await booksSync(firmId, g.clientId); };

const all = <T,>(table: any) => withFirm(firmId, (tx) => tx.select().from(table).where(eq(table.firmId, firmId))) as Promise<T[]>;
const opening = async () => { const l = (await all<any>(deLedgers)).filter((x) => /HDFC/.test(x.name)); return l.map((x) => (x.openingBalanceType === 'cr' ? -1 : 1) * Number(x.openingBalancePaise) / 100); };
async function send(open: number, month: string, lines: [string, string, number, string][]) {
  const id = await withFirm(firmId, async (tx) => {
    const [c] = await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `SD${randomUUID().slice(0, 12)}`, messageTs: new Date(`2026-${month}-28T08:30:00Z`), kind: 'document', status: 'statement' } as any).returning();
    const [s] = await tx.insert(bankStatements).values({ firmId, clientId: g.clientId, captureId: c!.id, bankName: 'HDFC Bank', fileKey: `t/${randomUUID()}`, bankAccountId: bank, parseStatus: 'parsed', openingBalancePaise: P(open), periodStart: new Date(`2026-${month}-01T06:30:00Z`), periodEnd: new Date(`2026-${month}-28T06:30:00Z`) } as any).returning();
    for (const [day, narration, r, utr] of lines) await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: bank, postedAt: new Date(`2026-${month}-${day}T06:30:00Z`), narration, debitPaise: r < 0 ? P(-r) : 0, creditPaise: r > 0 ? P(r) : 0, extractedUtr: utr, lineHash: randomUUID() } as any);
    return c!.id;
  });
  await run();
  return id;
}
const owner = async () => {
  await withFirm(firmId, (tx) => tx.update(firms).set({ kind: 'user' }).where(eq(firms.id, firmId)));
  held.ctx = ctx();
  return { ...ctx(), clientId: g.clientId, clientName: 'Flow', impersonating: false };
};

it('a statement deleted: its lines, entries, answered vouchers and opening balance are all gone; the photo entry stays', async () => {
  const D = await import(`${DE}/ownerDelete`), o = await owner();
  const id = await send(37144.46, '11', [['05', 'UPI/DR/630000000901/KANNAN', -731, '630000000901'], ['06', 'UPI/DR/630000000902/MANI', -253, '630000000902']]);
  await withFirm(firmId, async (tx) => {
    const [c] = await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `SF${randomUUID().slice(0, 12)}`, messageTs: new Date('2026-11-09T08:30:00Z'), kind: 'image', caption: 'tea', status: 'extracted' } as any).returning();
    await insertEntry(tx, { firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, source: 'screenshot', amountPaise: P(90), txnAt: new Date('2026-11-09T08:00:00Z'), direction: 'outflow', partyName: 'Selvi', narration: 'tea', accountId: bank, reviewState: 'auto_approved' } as any, null);
    await tx.update(transactions).set({ narration: 'Shop rent', reviewedBy: ownerId, reviewedAt: new Date(), reviewState: 'approved' }).where(and(eq(transactions.source, 'statement'), eq(transactions.amountPaise, P(253))));
  });
  await run();
  expect(await opening()).toEqual([37144.46]);
  expect((await all<any>(deVouchers)).filter((v) => v.status === 'active').map((v) => Number(v.totalDebitPaise)).sort()).toEqual([P(253), P(90)]);
  await D.deleteOwnerSend(o, id);
  for (const again of [0, 1]) {
    expect(await opening(), `sync ${again}`).toEqual([0]);
    expect([(await all(bankStatements)).length, (await all(bankLines)).length, (await all(deBankStatementLines)).length]).toEqual([0, 0, 0]);
    expect((await all<any>(transactions)).map((t) => [t.source, Number(t.amountPaise)])).toEqual([['screenshot', P(90)]]);
    await run();
  }
  expect((await all<any>(deVouchers)).map((v) => Number(v.totalDebitPaise))).toEqual([P(90)]);
});

it('one of two statements deleted: the bank opens with what the other says; a balance typed by a person is kept', async () => {
  const D = await import(`${DE}/ownerDelete`), o = await owner();
  const oct = await send(1000, '10', [['05', 'UPI/DR/630000000921/KANNAN', -11, '630000000921']]);
  const nov = await send(2500, '11', [['05', 'UPI/DR/630000000922/KANNAN', -12, '630000000922']]);
  await run();
  expect(await opening()).toEqual([1000]);
  await D.deleteOwnerSend(o, oct); await run();
  expect(await opening()).toEqual([2500]);
  await withFirm(firmId, (tx) => tx.update(deLedgers).set({ openingBalancePaise: P(7000) }).where(and(eq(deLedgers.firmId, firmId), eq(deLedgers.openingBalancePaise, P(2500)))));
  await D.deleteOwnerSend(o, nov); await run();
  expect(await opening()).toEqual([7000]);
});

it('the firm\'s own statement delete takes the opening balance out at the next sync', async () => {
  held.ctx = ctx();
  await send(1500, '11', [['05', 'UPI/DR/630000000911/KANNAN', -731, '630000000911']]);
  expect(await opening()).toEqual([1500]);
  const [st] = await all<any>(bankStatements);
  const { DELETE } = await import(`${DE}/routes/api/statements/[id]/route`);
  await DELETE(new Request('http://x/', { method: 'DELETE' }), { params: Promise.resolve({ id: st.id }) });
  await run();
  expect(await opening()).toEqual([0]);
});

it('company login: a statement deleted takes the entries only it made and their vouchers; one with a photo stays', async () => {
  held.ctx = ctx();
  await send(1500, '11', [['05', 'UPI/DR/630000000931/KANNAN', -731, '630000000931'], ['06', 'UPI/DR/630000000932/MANI', -253, '630000000932'], ['09', 'UPI/DR/630000000933/SELVI', -90, '630000000933']]);
  await withFirm(firmId, async (tx) => {
    const [c] = await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `SF${randomUUID().slice(0, 12)}`, messageTs: new Date('2026-11-09T08:30:00Z'), kind: 'image', caption: 'tea', status: 'extracted' } as any).returning();
    await insertEntry(tx, { firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, source: 'screenshot', amountPaise: P(90), txnAt: new Date('2026-11-09T08:00:00Z'), direction: 'outflow', partyName: 'Selvi', narration: 'tea', utr: '630000000933', accountId: bank, reviewState: 'auto_approved' } as any, null);
    await tx.update(transactions).set({ narration: 'Shop rent', reviewedBy: ownerId, reviewedAt: new Date(), reviewState: 'approved' }).where(and(eq(transactions.source, 'statement'), eq(transactions.amountPaise, P(253))));
  });
  await run();
  const active = async () => (await all<any>(deVouchers)).filter((v) => v.status === 'active').map((v) => Number(v.totalDebitPaise)).sort();
  expect(await active()).toEqual([P(253), P(90)]);
  const [st] = await all<any>(bankStatements);
  const { DELETE } = await import(`${DE}/routes/api/statements/[id]/route`);
  const r = await DELETE(new Request('http://x/', { method: 'DELETE' }), { params: Promise.resolve({ id: st.id }) });
  expect(r.status).toBe(200);
  for (const again of [0, 1]) {
    expect(await active(), `sync ${again}`).toEqual([P(90)]);
    expect((await all<any>(transactions)).filter((t) => t.source === 'statement')).toEqual([]);
    expect([(await all(bankLines)).length, (await all(deBankStatementLines)).length]).toEqual([0, 0]);
    await run();
  }
  expect(await opening()).toEqual([0]);
});

it('company login: a photo deleted takes its entry and voucher, and the bank line it explained is open again', async () => {
  held.ctx = ctx();
  await send(1500, '11', [['09', 'UPI/DR/630000000943/SELVI', -90, '630000000943']]);
  const cap = await withFirm(firmId, async (tx) => {
    const [c] = await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `SF${randomUUID().slice(0, 12)}`, messageTs: new Date('2026-11-09T08:30:00Z'), kind: 'image', caption: 'tea', status: 'extracted' } as any).returning();
    await insertEntry(tx, { firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, source: 'screenshot', amountPaise: P(90), txnAt: new Date('2026-11-09T08:00:00Z'), direction: 'outflow', partyName: 'Selvi', narration: 'tea', utr: '630000000943', accountId: bank, reviewState: 'auto_approved' } as any, null);
    return c!.id;
  });
  await run();
  expect((await all<any>(bankLines))[0]!.transactionId).toBeTruthy();
  const { DELETE } = await import(`${DE}/routes/api/captures/[id]/route`);
  expect((await DELETE(new Request('http://x/', { method: 'DELETE' }), { params: Promise.resolve({ id: cap }) })).status).toBe(200);
  const [line] = await all<any>(bankLines);
  expect([line.transactionId, line.matchState]).toEqual([null, 'unmatched']);
  await run();
  expect((await all<any>(deVouchers)).filter((v) => v.status === 'active')).toEqual([]);
  expect((await all<any>(deBankStatementLines)).map((l) => l.status)).toEqual(['unmatched']);
});
