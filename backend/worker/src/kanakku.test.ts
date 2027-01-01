/** Kanakku → Ledger → Books, against a small stand-in for Kanakku that follows the shared rules (real Postgres; no AI). */
import { createServer, type Server } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { and, bankAccounts, bankLines, bankStatements, captures, clients, closeAppDb, deBillAllocations, deFinancialYears, deLedgers, deVoucherEntries, deVouchers, entryProofs, eq, firms, kanakkuConnections, kanakkuRecords, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { insertEntry, lockClient } from '@ledgerlens/server';
import { sealKey } from '@ledgerlens/server/kanakku';
import { forgetKanakku } from '@ledgerlens/server/kanakku-records';
import { booksSync } from './processors/books-sync';
import { kanakkuSync } from './processors/kanakku-sync';
import { reconcile } from './processors/reconcile';

vi.mock('server-only', () => ({}));
/* eslint-disable @typescript-eslint/no-explicit-any -- test data */
const P = (r: number) => Math.round(r * 100);

const kanakku = { records: [] as any[], files: new Map<string, Buffer>(), size: 200, fail: null as null | { status: number; code?: string; after?: string }, calls: [] as string[], challenge: '', revoked: 0, stopAt: null as null | number, business: { id: '12', name: 'Sri Balaji Traders', gstin: '33AAAPL1234C1ZV' as string | null, state: 'Tamil Nadu', whatsappConnected: false } };
let server: Server;
beforeAll(async () => {
  server = createServer((q, a) => {
    const u = new URL(q.url!, 'http://k'), send = (status: number, body: unknown, h = {}) => { a.writeHead(status, { 'content-type': 'application/json', ...h }); a.end(JSON.stringify(body)); };
    kanakku.calls.push(u.pathname);
    if (u.pathname.endsWith('/token')) {
      let body = ''; q.on('data', (d) => (body += d)); q.on('end', () => {
        const b = JSON.parse(body), ok = b.code === 'one-time' && b.client_secret === 'test-only' && createHash('sha256').update(b.code_verifier).digest('base64url') === kanakku.challenge && b.redirect_uri.endsWith('/api/my/kanakku/callback');
        kanakku.challenge = '';
        return ok ? send(200, { access_token: 'kc_test', business: kanakku.business }) : send(400, { error: 'x', code: 'invalid_grant' });
      });
      return;
    }
    if (u.pathname.endsWith('/revoke')) { kanakku.revoked++; return send(200, { ok: true }); }
    if (q.headers.authorization !== 'Bearer kc_test') return send(401, { error: 'x', code: 'invalid_token' });
    if (u.pathname.endsWith('/v1/business')) return send(200, kanakku.business);
    if (kanakku.fail) return send(kanakku.fail.status, { error: 'x', code: kanakku.fail.code }, kanakku.fail.after ? { 'retry-after': kanakku.fail.after } : {});
    if (u.pathname.endsWith('/v1/changes')) {
      const c = u.searchParams.get('cursor');
      if (c === 'broken') return send(400, { error: 'x', code: 'bad_cursor' });
      if (kanakku.stopAt !== null && Number(c ?? 0) >= kanakku.stopAt) return void q.socket.destroy();
      const at = Number(c ?? 0), next = Math.min(at + kanakku.size, kanakku.records.length);
      return send(200, { records: kanakku.records.slice(at, next), nextCursor: String(next), hasMore: next < kanakku.records.length });
    }
    const f = kanakku.files.get(u.pathname.split('/').pop()!);
    if (!f) return send(404, { error: 'x', code: 'not_found' });
    a.writeHead(200, { 'content-type': 'image/jpeg' }); a.end(f);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.KANAKKU_URL = `http://127.0.0.1:${(server.address() as any).port}`;
  process.env.KANAKKU_CLIENT_ID = 'capnero'; process.env.KANAKKU_CLIENT_SECRET = 'test-only';
});
afterAll(async () => { server.close(); await closeAppDb(); });

let firmId = '', ownerId = '', clientId = '', groupId = '', bank = '';
beforeEach(async () => {
  Object.assign(kanakku, { records: [], files: new Map(), size: 200, fail: null, calls: [], challenge: '', revoked: 0, stopAt: null });
  kanakku.business.gstin = '33AAAPL1234C1ZV'; kanakku.business.whatsappConnected = false;
  ({ firmId, ownerId } = await makeFirm());
  const g = await makeGroup(firmId, { clientName: `Kan ${randomUUID().slice(0, 6)}` });
  clientId = g.clientId; groupId = g.groupId;
  await withFirm(firmId, async (tx) => {
    await tx.update(firms).set({ kind: 'user' }).where(eq(firms.id, firmId));
    await tx.update(clients).set({ gstin: '33AAAPL1234C1ZV' }).where(eq(clients.id, clientId));
    bank = (await tx.insert(bankAccounts).values({ firmId, clientId, kind: 'bank', bankName: 'HDFC Bank', accountMasked: 'XX4321', last4: '4321', openingBalancePaise: 0, openingDate: '2026-04-01' }).returning())[0]!.id;
    await tx.insert(kanakkuConnections).values({ firmId, clientId, businessId: '12', businessName: 'x', keyEnc: sealKey('kc_test'), status: 'active', fromDate: '2026-04-01' });
  });
});

const all = <T = any,>(t: any) => withFirm(firmId, (tx) => tx.select().from(t).where(eq(t.firmId, firmId))) as Promise<T[]>;
const post = async () => { await reconcile(firmId, { clientId }); await booksSync(firmId, clientId); };
const fetchNow = async () => { const r = await kanakkuSync(firmId, clientId); await post(); return r; };
const conn = async () => (await all(kanakkuConnections))[0];
const rec = async (type: string, id: string) => (await all(kanakkuRecords)).find((r) => r.recordType === type && r.recordId === id);
const live = async () => (await all(transactions)).filter((t) => !['rejected', 'duplicate'].includes(t.reviewState));
const vouchers = async () => (await all(deVouchers)).filter((v) => v.status === 'active' && !v.deletedAt);
/** ledger → rupees, debit positive, of the live vouchers */
async function balances(): Promise<Record<string, number>> {
  const ids = new Set((await vouchers()).map((v) => v.id)), names = new Map((await all(deLedgers)).map((l) => [l.id, /^HDFC/.test(l.name) ? 'HDFC Bank' : l.name]));
  const out: Record<string, number> = {};
  for (const e of await all(deVoucherEntries)) if (ids.has(e.voucherId)) out[names.get(e.ledgerId)] = Math.round(((out[names.get(e.ledgerId)] ?? 0) + (e.entryType === 'dr' ? 1 : -1) * Number(e.amountPaise) / 100) * 100) / 100;
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}

const ramesh = { id: '77', name: 'Ramesh', company: 'Lotus Interiors', phone: null, gstin: '33AABCL5678K1Z4', state: 'Tamil Nadu' };
const invoice = (id: string, number: string, over: any = {}) => ({ type: 'invoice', id, updatedAt: 'x', status: 'issued', number, date: '2026-12-10', dueDate: null, customer: ramesh, gstApplied: true, interState: false, subtotalPaise: P(10000), discountPaise: 0, taxablePaise: P(10000), cgstPaise: P(900), sgstPaise: P(900), igstPaise: 0, roundOffPaise: 0, totalPaise: P(11800), lines: [{ description: 'Office chair', hsn: '9401', quantity: '2', unit: 'nos', ratePaise: P(5000), taxablePaise: P(10000), taxRate: '18', cgstPaise: P(900), sgstPaise: P(900), igstPaise: 0, amountPaise: P(11800) }], paidWithoutRecord: false, ...over });
const payment = (id: string, document: any, over: any = {}) => ({ type: 'payment', id, updatedAt: 'x', date: '2026-12-12', amountPaise: P(11800), method: 'upi', reference: '634512345678', note: null, receiptNumber: `R${id}`, customer: ramesh, document, ...over });
const expense = (id: string, over: any = {}) => ({ type: 'expense', id, updatedAt: 'x', date: '2026-12-11', amountPaise: P(500), gstPaise: 0, category: 'fuel', categoryName: 'Petrol and diesel', paidTo: null, method: 'cash', note: null, billFileId: null, ...over });
const gone = (type: string, id: string) => ({ type: 'deleted', id: `${type}:${id}`, of: { type, id }, updatedAt: 'x' });
const on = (id: string, number: string, over: any = {}) => ({ type: 'invoice', id, number, status: 'issued', ...over });
const file = (id: string, body: Buffer, over: any = {}) => { kanakku.files.set(id, body); return { type: 'file', id, updatedAt: 'x', sentAt: '2026-12-11T08:10:00.000Z', name: 'bill.jpg', mime: 'image/jpeg', size: body.length, sha256: createHash('sha256').update(body).digest('hex'), caption: null, madeRecords: [], ...over }; };
const JPG = Buffer.from('ffd8ffe000104a464946', 'hex');
const sent = (over: any) => withFirm(firmId, async (tx) => {
  const [c] = await tx.insert(captures).values({ firmId, clientId, clientGroupId: groupId, waMessageId: `S${randomUUID()}`, messageTs: new Date('2026-12-12T08:00:00Z'), kind: 'image', status: 'extracted' } as any).returning();
  return insertEntry(tx, { firmId, clientId, clientGroupId: groupId, captureId: c!.id, source: 'screenshot', reviewState: 'auto_approved', txnAt: new Date('2026-12-12T08:00:00Z'), direction: 'inflow', ...over } as any, { captureId: c!.id, kind: over.source ?? 'screenshot' });
});

it('invoice, its payment and an expense: right vouchers; the same data again changes nothing', async () => {
  kanakku.records = [invoice('501', 'INV-001'), payment('301', on('501', 'INV-001')), expense('55')];
  kanakku.size = 2; // two pages
  expect(await fetchNow()).toMatchObject({ state: 'done', changed: 3 });
  const want = await balances();
  expect(want).toMatchObject({ 'HDFC Bank': 11800, Cash: -500 });
  expect(want['Lotus Interiors']).toBeUndefined(); // settled
  expect(Object.entries(want).filter(([k]) => /sales/i.test(k)).map(([, v]) => v)).toEqual([-10000]);
  expect(Object.entries(want).filter(([k]) => /gst/i.test(k)).map(([, v]) => v).sort()).toEqual([-900, -900]);
  expect((await all(deBillAllocations)).map((b) => [b.method, b.billRef]).sort()).toEqual([['against', 'INV-001'], ['new', 'INV-001']]);
  const n = (await vouchers()).length;
  await withFirm(firmId, (tx) => tx.update(kanakkuConnections).set({ cursor: null }).where(eq(kanakkuConnections.firmId, firmId)));
  expect(await fetchNow()).toMatchObject({ state: 'done', changed: 0 });
  expect([(await vouchers()).length, (await live()).length, await balances()]).toEqual([n, 3, want]);
  expect((await conn()).lastFetchedAt).toBeTruthy();
});

it('IGST, bill of supply, round off and credit note', async () => {
  const none = { cgstPaise: 0, sgstPaise: 0 };
  kanakku.records = [
    invoice('1', 'A-1', { ...none, interState: true, igstPaise: P(1800), customer: { ...ramesh, id: '1', company: 'Delhi Mart', gstin: '07AABCD1234E1Z2' } }),
    invoice('2', 'A-2', { ...none, gstApplied: false, totalPaise: P(10000), customer: { ...ramesh, id: '2', company: 'Plain Stores', gstin: null } }),
    invoice('3', 'A-3', { subtotalPaise: P(10500), discountPaise: P(500), taxablePaise: P(9999.6), cgstPaise: P(899.96), sgstPaise: P(899.96), roundOffPaise: P(0.48), totalPaise: P(11800) }),
    { ...invoice('4', 'CN-1', { taxablePaise: P(1000), cgstPaise: P(90), sgstPaise: P(90), totalPaise: P(1180) }), type: 'credit_note', against: { id: '3', number: 'A-3' }, reason: 'one returned' },
  ];
  await fetchNow();
  expect((await all(kanakkuRecords)).map((r) => [r.state, r.error])).toEqual(Array(4).fill(['taken', null]));
  const b = await balances();
  expect(b).toMatchObject({ 'Delhi Mart': 11800, 'Plain Stores': 10000, 'Lotus Interiors': 10620 });
  const sum = (re: RegExp) => Math.round(Object.entries(b).filter(([k]) => re.test(k)).reduce((s, [, v]) => s + v, 0) * 100) / 100;
  expect([sum(/igst/i), sum(/cgst/i), sum(/sgst/i), sum(/round/i)]).toEqual([-1800, -809.96, -809.96, -0.48]);
  expect((await vouchers()).length).toBe(4);
});

it('payment before its invoice, and an advance on a quotation', async () => {
  kanakku.records = [payment('9', on('70', 'INV-70')), payment('10', { type: 'quotation', id: '8', number: 'Q-8', status: 'issued' }, { reference: 'adv', amountPaise: P(2000) })];
  await fetchNow();
  expect((await balances())['Lotus Interiors']).toBe(-13800);
  kanakku.records.push(invoice('70', 'INV-70'), invoice('71', 'INV-71', { taxablePaise: P(2000), cgstPaise: 0, sgstPaise: 0, totalPaise: P(2000), gstApplied: false }), payment('10', on('71', 'INV-71'), { reference: 'adv', amountPaise: P(2000) }));
  await fetchNow();
  expect((await balances())['Lotus Interiors']).toBeUndefined();
  expect((await live()).length).toBe(4);
  expect((await all(deBillAllocations)).filter((b) => b.method === 'against').map((b) => b.billRef).sort()).toEqual(['INV-70', 'INV-71']);
});

it('an advance Books has already set against the new invoice stays settled', async () => {
  const q = { type: 'quotation', id: '8', number: 'Q-8', status: 'issued' };
  kanakku.records = [payment('10', q)];
  await fetchNow();
  kanakku.records.push(invoice('71', 'INV-71'));
  await fetchNow();
  kanakku.records.push(payment('10', on('71', 'INV-71')));
  await fetchNow();
  expect((await balances())['Lotus Interiors']).toBeUndefined();
  const a = (await all(deBillAllocations)).map((b) => [b.method, b.billRef.slice(0, 3), Number(b.amountPaise)]).sort();
  expect(a).toEqual([['advance', 'ADV', P(11800)], ['against', 'ADV', P(11800)]]);
});

it('sent already by the user: the invoice photo and the payment screenshot are linked, not doubled', async () => {
  const bill = await sent({ source: 'bill', billKind: 'sale', billNo: 'INV-001', amountPaise: P(11800), partyName: 'Lotus Interiors', billTax: { partyGstin: null, taxablePaise: P(10000), cgstPaise: P(900), sgstPaise: P(900), igstPaise: 0 } });
  const shot = await sent({ amountPaise: P(11800), utr: '634512345678', payMode: 'upi', partyName: 'RAMESH K' });
  await sent({ source: 'bill', billKind: 'sale', billNo: 'INV-002', amountPaise: P(900), partyName: 'Lotus Interiors' });
  kanakku.records = [invoice('501', 'INV-001'), payment('301', on('501', 'INV-001')), invoice('502', 'INV-002')];
  await fetchNow();
  expect(await rec('invoice', '501')).toMatchObject({ state: 'linked', transactionId: bill });
  expect(await rec('payment', '301')).toMatchObject({ state: 'linked', transactionId: shot });
  expect(await rec('invoice', '502')).toMatchObject({ state: 'waiting', question: { kind: 'invoice_amount' } });
  expect((await live()).length).toBe(3);
  // Cancelled in Kanakku: the user's own entry stays, and they are asked.
  kanakku.records.push(invoice('501', 'INV-001', { status: 'cancelled' }));
  await fetchNow();
  expect(await rec('invoice', '501')).toMatchObject({ state: 'linked', question: { kind: 'cancel_linked' } });
  expect((await live()).length).toBe(3);
});

it('the payment on the bank statement too: one receipt', async () => {
  kanakku.records = [invoice('501', 'INV-001'), payment('301', on('501', 'INV-001')), payment('302', on('501', 'INV-001'), { reference: null, amountPaise: P(700), method: 'neft', date: '2026-12-14' })];
  await fetchNow();
  await withFirm(firmId, async (tx) => {
    const [s] = await tx.insert(bankStatements).values({ firmId, clientId, bankName: 'HDFC Bank', fileKey: `t/${randomUUID()}`, bankAccountId: bank, parseStatus: 'parsed', openingBalancePaise: 0, periodStart: new Date('2026-12-01T06:30:00Z'), periodEnd: new Date('2026-12-28T06:30:00Z') } as any).returning();
    for (const [day, n, r, utr] of [['12', 'UPI/CR/634512345678/RAMESH', 11800, '634512345678'], ['14', 'NEFT CR LOTUS INTERIORS', 700, null]] as const) await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: bank, postedAt: new Date(`2026-12-${day}T06:30:00Z`), narration: n, debitPaise: 0, creditPaise: P(r), extractedUtr: utr, lineHash: randomUUID() } as any);
  });
  await post(); await post();
  expect((await all(bankLines)).map((l) => l.matchState)).toEqual(['matched', 'matched']);
  expect((await vouchers()).filter((v) => /receipt/i.test(v.voucherType ?? v.type ?? JSON.stringify(v))).length).toBe(2);
  expect((await balances())['HDFC Bank']).toBe(12500);
});

it('changed, cancelled and deleted are followed; a voucher a person changed is asked about', async () => {
  kanakku.records = [invoice('501', 'INV-001'), invoice('502', 'INV-002'), payment('301', on('501', 'INV-001')), expense('55'), expense('56', { amountPaise: P(80), category: 'food', categoryName: 'Food and tea' })];
  await fetchNow();
  kanakku.records.push(expense('55', { amountPaise: P(650) }), gone('payment', '301'), invoice('502', 'INV-002', { status: 'cancelled' }));
  await fetchNow();
  expect(await balances()).toMatchObject({ Cash: -730, 'Lotus Interiors': 11800 });
  expect((await balances())['HDFC Bank']).toBeUndefined();
  const x = (await rec('expense', '56'))!;
  await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewedBy: ownerId, narration: 'tea for guests' }).where(eq(transactions.id, x.transactionId)));
  kanakku.records.push(expense('56', { amountPaise: P(95) }));
  await fetchNow();
  expect(await rec('expense', '56')).toMatchObject({ state: 'taken', question: { kind: 'changed' } });
  expect((await balances()).Cash).toBe(-730);
});

it('a closed year is not touched', async () => {
  kanakku.records = [expense('55')];
  await fetchNow();
  await withFirm(firmId, (tx) => tx.update(deFinancialYears).set({ closed: true }).where(eq(deFinancialYears.firmId, firmId)));
  kanakku.records.push(expense('55', { amountPaise: P(650) }), expense('57'), gone('expense', '55'));
  await fetchNow();
  expect(await rec('expense', '57')).toMatchObject({ state: 'waiting', question: { kind: 'locked' } });
  expect(await rec('expense', '55')).toMatchObject({ state: 'taken', question: { kind: 'locked' } });
  expect((await balances()).Cash).toBe(-500);
});

it('removed by the user: nothing comes back', async () => {
  kanakku.records = [invoice('501', 'INV-001'), expense('55')];
  await fetchNow();
  await withFirm(firmId, async (tx) => { await lockClient(tx, clientId); await forgetKanakku(tx, clientId, 'all'); await tx.delete(transactions).where(eq(transactions.firmId, firmId)); await tx.update(kanakkuConnections).set({ cursor: null }).where(eq(kanakkuConnections.firmId, firmId)); });
  kanakku.records.push(expense('55', { amountPaise: P(1) }), expense('60'));
  await fetchNow();
  expect((await live()).map((t) => Number(t.amountPaise))).toEqual([P(500)]);
  expect((await rec('expense', '55'))!.state).toBe('removed_by_user');
});

it('paid with no record, method other, a materials purchase, unknown and broken records', async () => {
  await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId, kind: 'bank', bankName: 'SBI', accountMasked: 'XX1111', last4: '1111', openingBalancePaise: 0 }));
  kanakku.records = [invoice('501', 'INV-001', { paidWithoutRecord: true }), expense('55', { method: 'other' }), { type: 'gift', id: '1' }, expense('58', { amountPaise: 'lots' }), invoice('9', 'BAD', { totalPaise: 5 }),
    expense('59', { category: 'materials', categoryName: 'Materials and stock', paidTo: 'Star Traders', amountPaise: P(3000) })];
  await fetchNow();
  expect(await rec('invoice_paid', '501')).toMatchObject({ state: 'waiting', question: { kind: 'paid' } });
  expect(await rec('expense', '55')).toMatchObject({ state: 'waiting', question: { kind: 'account' } });
  expect(await rec('expense', '58')).toMatchObject({ state: 'failed' });
  expect(await rec('invoice', '9')).toMatchObject({ state: 'failed' });
  const b = await balances();
  expect(b).toMatchObject({ 'Lotus Interiors': 11800, Cash: -3000 });
  expect(Object.entries(b).filter(([k]) => /purchase|stock/i.test(k)).map(([, v]) => v)).toEqual([3000]);
  expect((await conn()).lastFetchedAt).toBeTruthy();
});

it('files: read like a sent file, or only the proof of what was made; one that waits, one that is gone', async () => {
  const one = Buffer.concat([JPG, Buffer.from('one')]), two = Buffer.concat([JPG, Buffer.from('two')]);
  kanakku.records = [expense('55', { billFileId: '900' }), file('f_1', one, { caption: 'petrol 500', madeRecords: [{ type: 'expense', id: '55' }] }), file('f_2', two, { caption: 'rent' }), file('f_3', two, { madeRecords: [{ type: 'payment', id: '404' }] }), file('f_4', two)];
  kanakku.files.delete('f_4'); kanakku.files.set('900', one);
  await fetchNow();
  expect((await live()).length).toBe(1);
  expect((await all(entryProofs)).length).toBe(1);
  expect((await all(captures)).map((c) => [c.caption, c.status]).sort()).toEqual([['petrol 500', 'extracted'], ['rent', 'received']]);
  expect((await rec('file', 'f_3'))!.state).toBe('waiting');
  expect(await rec('file', 'f_4')).toMatchObject({ state: 'failed', error: expect.stringMatching(/no longer in Kanakku/) });
  await fetchNow();
  expect((await all(captures)).length).toBe(2);
});

it('key ended, busy, and a place that is no longer usable', async () => {
  kanakku.records = [expense('55')];
  kanakku.fail = { status: 429, after: '60' };
  await fetchNow();
  const c = await conn();
  expect(c.fails).toBe(1);
  expect(c.retryAt.getTime() - Date.now()).toBeGreaterThan(50_000);
  kanakku.fail = null;
  expect(await fetchNow()).toEqual({ state: 'later' });
  await withFirm(firmId, (tx) => tx.update(kanakkuConnections).set({ retryAt: null, cursor: 'broken' }).where(eq(kanakkuConnections.firmId, firmId)));
  expect(await fetchNow()).toMatchObject({ state: 'done', changed: 1 });
  expect(await conn()).toMatchObject({ fails: 0, lastError: null, cursor: '1' });
  await withFirm(firmId, (tx) => tx.update(kanakkuConnections).set({ keyEnc: sealKey('kc_old') }).where(eq(kanakkuConnections.firmId, firmId)));
  await fetchNow();
  expect(await conn()).toMatchObject({ status: 'reconnect', keyEnc: null });
  expect((await vouchers()).length).toBe(1);
});

it('paid into a bank not in the books yet', async () => {
  await withFirm(firmId, (tx) => tx.delete(bankAccounts).where(eq(bankAccounts.id, bank)));
  kanakku.records = [invoice('501', 'INV-001', { paidWithoutRecord: true })];
  await fetchNow();
  const [q] = await asks();
  expect(q.paid.accounts.at(-1)).toEqual({ id: 'bank', label: 'Bank' });
  await answer(q.id, { choice: 'paid', date: '2026-12-15', amountPaise: P(11800), accountId: 'bank' });
  expect((await balances())['Lotus Interiors']).toBeUndefined();
  expect((await balances()).Cash).toBeUndefined();
});

it('stopped halfway: goes on from the next page, nothing lost or doubled', async () => {
  kanakku.records = Array.from({ length: 7 }, (_, i) => expense(String(i + 1), { amountPaise: P(100 + i) }));
  Object.assign(kanakku, { size: 3, stopAt: 3 });
  expect(await fetchNow()).toEqual({ state: 'later' });
  expect((await live()).length).toBe(3);
  expect((await conn()).cursor).toBe('3');
  kanakku.stopAt = null;
  await withFirm(firmId, (tx) => tx.update(kanakkuConnections).set({ retryAt: null }));
  await Promise.all([fetchNow(), kanakkuSync(firmId, clientId)]);
  await fetchNow();
  expect((await live()).length).toBe(7);
  expect((await vouchers()).length).toBe(7);
});

it('another firm sees nothing of it', async () => {
  const other = await makeFirm();
  expect(await withFirm(other.firmId, (tx) => tx.select().from(kanakkuConnections))).toEqual([]);
  expect(await withFirm(other.firmId, (tx) => tx.select().from(kanakkuRecords).where(and(eq(kanakkuRecords.firmId, firmId))))).toEqual([]);
});

const O = '@ledgerlens/modules/owner/server', DE = '@ledgerlens/modules/data-entry/server';
const owner = async () => {
  const [f] = await withFirm(firmId, (tx) => tx.select().from(firms).where(eq(firms.id, firmId)));
  return { firmId, clientId, clientName: 'x', user: { id: ownerId, name: 'O', email: 'o@test.local' }, role: 'owner', impersonating: false, firm: f, db: (fn: any) => withFirm(firmId, fn, { userId: ownerId }), can: () => true } as any;
};
const asks = async () => { const K = await import(`${O}/kanakku`); return K.kanakkuQuestions(await owner()) as Promise<any[]>; };
const answer = async (id: string, input: any) => { const A = await import(`${DE}/ownerKanakku`); await A.answerKanakku(await owner(), id, input); await post(); };
const old = () => withFirm(firmId, async (tx) => { const d = new Date(Date.now() - 3_600_000); await tx.update(transactions).set({ updatedAt: d }); await tx.update(bankStatements).set({ updatedAt: d }); });

it('connect: allowed once, wrong state or user refused, different GSTIN asked, disconnect and connect again make no doubles', async () => {
  const K = await import(`${O}/kanakku`), o = await owner();
  await withFirm(firmId, (tx) => tx.delete(kanakkuConnections).where(eq(kanakkuConnections.firmId, firmId)));
  const go = async (over: Record<string, string> = {}, who = o) => {
    const { url, cookie } = K.startConnect(o, 'start'), q = new URL(url).searchParams;
    expect(url).toMatch(/\/connect\/capnero\?client_id=capnero&redirect_uri=.*code_challenge_method=S256$/);
    expect(cookie).not.toContain(q.get('state'));
    kanakku.challenge = q.get('code_challenge')!;
    return K.finishConnect(who, new URLSearchParams({ code: 'one-time', state: q.get('state')!, ...over }), cookie);
  };
  expect(await go({ state: 'other' })).toBe('again');
  expect(await go({}, { ...o, user: { ...o.user, id: 'someone' } })).toBe('again');
  expect(await go({ error: 'access_denied' })).toBe('cancelled');
  expect(await go({ code: 'used' })).toBe('again');
  expect(await all(kanakkuConnections)).toEqual([]);
  kanakku.business.gstin = '29AAAPL1234C1ZK';
  expect(await go()).toBe('check');
  kanakku.records = [invoice('501', 'INV-001'), expense('55')];
  expect(await fetchNow()).toEqual({ state: 'nothing' });
  expect((await K.ownerKanakku(o)).confirm).toEqual({ theirs: '29AAAPL1234C1ZK', ours: '33AAAPL1234C1ZV' });
  await K.kanakkuAction(o, 'right');
  await fetchNow();
  const n = (await vouchers()).length;
  expect(n).toBe(2);
  await K.kanakkuAction(o, 'disconnect');
  expect(kanakku.revoked).toBe(1);
  expect(await conn()).toMatchObject({ status: 'disconnected', keyEnc: null });
  expect((await vouchers()).length).toBe(n);
  kanakku.business.gstin = '33AAAPL1234C1ZV';
  expect(await go()).toBe('connected');
  expect((await conn()).keyEnc).not.toContain('kc_test');
  await fetchNow();
  expect((await vouchers()).length).toBe(n);
});

it('only the Connect screen while Kanakku is not connected: the first time, and after a disconnect', async () => {
  const K = await import(`${O}/kanakku`), o = await owner();
  const status = (s: 'active' | 'reconnect') => withFirm(firmId, (tx) => tx.update(kanakkuConnections).set({ status: s }).where(eq(kanakkuConnections.clientId, clientId)));
  expect(await K.kanakkuGate(o)).toBe(false); // switched off
  process.env.KANAKKU_REQUIRED_FROM = '2026-01-01';
  try {
    expect(await K.kanakkuGate(o)).toBe(false); // connected
    await status('reconnect'); // ended in Kanakku
    expect(await K.kanakkuGate(o)).toBe(true);
    await status('active');
    await K.kanakkuAction(o, 'disconnect');
    expect(await K.kanakkuGate(o)).toBe(true);
    expect(await K.kanakkuGate({ ...o, firm: { ...o.firm, createdAt: new Date('2025-12-31T10:00:00Z') } })).toBe(false);
    await withFirm(firmId, (tx) => tx.delete(kanakkuConnections).where(eq(kanakkuConnections.clientId, clientId)));
    expect(await K.kanakkuGate(o)).toBe(true); // never connected
  } finally { delete process.env.KANAKKU_REQUIRED_FROM; }
});

it('questions: how an invoice was paid, then the real payment; which account; a changed voucher', async () => {
  const sbi = await withFirm(firmId, async (tx) => (await tx.insert(bankAccounts).values({ firmId, clientId, kind: 'bank', bankName: 'SBI', accountMasked: 'XX1111', last4: '1111', openingBalancePaise: 0 }).returning())[0]!.id);
  kanakku.records = [invoice('501', 'INV-001', { paidWithoutRecord: true }), expense('55', { method: 'other' }), expense('56', { amountPaise: P(80) })];
  await fetchNow();
  const q = await asks();
  expect(q.map((x) => x.title)).toEqual([expect.stringMatching(/Invoice INV-001 is marked paid/), expect.stringMatching(/which account/)]);
  await answer(q[0].id, { choice: 'paid', date: '2026-12-15', amountPaise: P(11800), accountId: bank });
  await answer(q[1].id, { choice: `account:${sbi}` });
  expect(await asks()).toEqual([]);
  expect(await balances()).toMatchObject({ 'HDFC Bank': 11800, Cash: -80 });
  expect((await balances())['Lotus Interiors']).toBeUndefined();
  // Entered in Kanakku later, on another day: still one receipt.
  kanakku.records.push(payment('301', on('501', 'INV-001'), { method: 'cash', reference: null }));
  await fetchNow();
  expect((await live()).length).toBe(4);
  expect(await balances()).toMatchObject({ Cash: 11720 });
  // The user changed the voucher in Books; Kanakku changes it too.
  const x = (await rec('expense', '56'))!;
  await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewedBy: ownerId }).where(eq(transactions.id, x.transactionId)));
  kanakku.records.push(expense('56', { amountPaise: P(95) }));
  await fetchNow();
  const [c] = await asks();
  expect(c.choices.map((y: any) => y.value)).toEqual(['kanakku', 'mine']);
  await answer(c.id, { choice: 'kanakku' });
  expect((await balances()).Cash).toBe(11705);
  await expect(answer(c.id, { choice: 'kanakku' })).rejects.toThrow(/already answered/);
});

it('questions: the user\'s own invoice with another amount; two lines that fit; removed there; deleting here', async () => {
  const D = await import(`${DE}/ownerDelete`);
  await sent({ source: 'bill', billKind: 'sale', billNo: 'INV-002', amountPaise: P(900), partyName: 'Lotus Interiors' });
  kanakku.records = [invoice('502', 'INV-002'), payment('302', on('502', 'INV-002'), { reference: null, amountPaise: P(700), method: 'neft', date: '2026-12-14' }), expense('55')];
  await fetchNow();
  const [q] = await asks();
  expect(q.title).toMatch(/different amount/);
  await answer(q.id, { choice: 'kanakku' });
  expect((await balances())['Lotus Interiors']).toBe(11100);
  expect((await all(entryProofs)).length).toBe(2); // its photo is the proof of the new entry too
  await withFirm(firmId, async (tx) => {
    const [s] = await tx.insert(bankStatements).values({ firmId, clientId, bankName: 'HDFC Bank', fileKey: `t/${randomUUID()}`, bankAccountId: bank, parseStatus: 'parsed', openingBalancePaise: 0, periodStart: new Date('2026-12-01T06:30:00Z'), periodEnd: new Date('2026-12-28T06:30:00Z') } as any).returning();
    for (const n of ['NEFT CR 0001', 'NEFT CR 0002']) await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: bank, postedAt: new Date('2026-12-14T06:30:00Z'), narration: n, debitPaise: 0, creditPaise: P(700), lineHash: randomUUID() } as any);
  });
  await post(); await old();
  const [l] = await asks();
  expect(l.choices.length).toBe(3);
  const Q = await import(`${O}/questions`), o = await owner();
  expect(await Q.questionCount(o)).toBe(1);
  await answer(l.id, { choice: l.choices[0].value });
  expect((await all(bankLines)).map((x) => x.matchState).sort()).toEqual(['matched', 'unmatched']);
  // Removed there after the user changed it here.
  const e = (await rec('expense', '55'))!;
  await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewedBy: ownerId }).where(eq(transactions.id, e.transactionId)));
  kanakku.records.push(gone('expense', '55'));
  await fetchNow();
  const r = (await asks()).find((x) => /removed in Kanakku/.test(x.title));
  await answer(r.id, { choice: 'remove' });
  expect((await balances()).Cash).toBeUndefined();
  // A voucher deleted here stays deleted, until everything is asked for again.
  const v = (await vouchers()).find((x) => Number(x.totalDebitPaise) === P(11800))!;
  await D.deleteOwnerVoucher(o, v.id);
  await withFirm(firmId, (tx) => tx.update(kanakkuConnections).set({ cursor: null }));
  await fetchNow();
  expect((await rec('invoice', '502'))!.state).toBe('removed_by_user');
  expect((await vouchers()).some((x) => Number(x.totalDebitPaise) === P(11800))).toBe(false);
  const K = await import(`${O}/kanakku`), W = await import(`${O}/owner`);
  await K.kanakkuAction(o, 'everything');
  await fetchNow();
  expect((await vouchers()).filter((x) => Number(x.totalDebitPaise) === P(11800)).length).toBe(1);
  // Clear all: the connection stays, the old data does not come back, new data does.
  await W.clearOwner(o);
  await withFirm(firmId, (tx) => tx.update(kanakkuConnections).set({ cursor: null }));
  kanakku.records.push(expense('99'));
  await fetchNow();
  expect((await live()).length).toBe(1);
  expect((await conn()).status).toBe('active');
});
