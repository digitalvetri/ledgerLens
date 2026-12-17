/**
 * Previous years sent in bulk, in any order and mixed kinds (real Postgres + RLS, Redis, S3; mock AI readers):
 * the Books start, the openings, year-end checks, mixed PDFs and ZIPs inside ZIPs.
 */
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mixedParts, type DocSortResult } from '@ledgerlens/core/documents';
import { and, clientDocuments, closeAppDb, deCapturePostings, deCompanies, deFinancialYears, deLedgers, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { booksSync } from './processors/books-sync';
import { enterDocument } from './processors/document-entries';
import { sortDocument } from './processors/documents';

const DE = '@ledgerlens/modules/data-entry/server';
let firmId = '', clientId = '';
beforeAll(async () => { ({ firmId } = await makeFirm()); });
beforeEach(async () => { ({ clientId } = await makeGroup(firmId, { clientName: `Old Years ${randomUUID().slice(0, 6)}` })); });
afterAll(() => closeAppDb());

/** Cash spends of ₹100, one on the 10th of each month given (YYYY-MM). */
async function spends(months: string[]) {
  await withFirm(firmId, (tx) => tx.insert(transactions).values(months.map((m) => ({
    firmId, clientId, shortId: randomUUID().slice(0, 8), amountPaise: 10_000, direction: 'outflow' as const, partyName: 'Tea Stall', narration: `Tea ${m}`,
    payMode: 'cash' as const, txnAt: new Date(`${m}-10T06:00:00Z`), reviewState: 'approved' as const, source: 'manual' as const, reviewedBy: 'test',
  })) as never));
}
const year = (y: number) => Array.from({ length: 12 }, (_, i) => `${i < 9 ? y : y + 1}-${String(((i + 3) % 12) + 1).padStart(2, '0')}`);
const sync = () => booksSync(firmId, clientId);
const company = async () => (await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, clientId), eq(deCompanies.space, 'auditos')))))[0]!;
const posted = async () => {
  const co = await company();
  const ps = await withFirm(firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.tallyCompanyId, co.id)));
  return { ok: ps.filter((p) => p.status === 'posted').length, failed: ps.filter((p) => p.status === 'failed').length };
};
const opening = async (name: string) => {
  const co = await company();
  const [l] = await withFirm(firmId, (tx) => tx.select().from(deLedgers).where(and(eq(deLedgers.tallyCompanyId, co.id), eq(deLedgers.name, name))));
  return l ? Number(l.openingBalancePaise) : null;
};
async function store(fileName: string, body: Buffer, mime: string, docType: string | null) {
  const id = randomUUID(), fileKey = keys.document(firmId, clientId, id, fileName);
  await putObject(fileKey, body, mime);
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime, bytes: body.length, fileKey, sha256: randomUUID(), status: docType ? 'sorted' : 'uploaded', docType, typeSource: docType ? 'ai' : null }));
  return id;
}
const doc = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;
/** A trial balance: cash against capital (`rent`: an income/expense line as well). */
async function trialBalance(date: string, cash: number, extra: string[] = []) {
  const csv = [`Trial Balance as on ${date}`, 'Particulars,Debit,Credit', `Cash in Hand,${cash},`, `Owner Capital,,${cash}`, ...extra].join('\n');
  const id = await store(`TB ${randomUUID().slice(0, 4)}.csv`, Buffer.from(csv), 'text/csv', 'trial_balance');
  await enterDocument(firmId, id);
  return id;
}
/** The queue's part: papers whose result was cleared are entered again. */
async function rework(...ids: string[]) { for (const id of ids) if (!(await doc(id)).result) await enterDocument(firmId, id); }
async function warnings() {
  const { booksWarnings } = (await import(`${DE}/booksWarnings`)) as { booksWarnings(c: string): Promise<{ key: string; count: number; detail: string }[]> };
  const { inBooks } = (await import(`${DE}/autoBooks`)) as { inBooks<T>(f: string, fn: () => Promise<T>): Promise<T> };
  const co = await company();
  const all = await inBooks(firmId, () => booksWarnings(co.id));
  return (key: string) => all.find((w) => w.key === key)!;
}

describe('old years in any order', () => {
  it('the newest year first, then older years → the start moves back and every entry posts', async () => {
    await spends(['2026-04', '2026-05']);
    await sync();
    expect((await company()).booksBeginFrom).toBe('2026-04-01');
    await spends(year(2025));
    await sync();
    expect((await company()).booksBeginFrom).toBe('2025-04-01');
    await spends(year(2024));
    await sync();
    expect((await company()).booksBeginFrom).toBe('2024-04-01');
    expect(await posted()).toEqual({ ok: 26, failed: 0 });
    const w = (await warnings())('years_received');
    expect(w.detail).toMatch(/2024-25: 12 entries, 12 in Books\./);
  });

  it('two stray old bills do not move the start; the accountant is told why they wait', async () => {
    await spends(['2026-04', '2026-05']);
    await sync();
    await spends(['2024-06', '2024-07']);
    await sync();
    expect((await company()).booksBeginFrom).toBe('2026-04-01');
    expect(await posted()).toEqual({ ok: 2, failed: 2 });
    const w = (await warnings())('before_books_begin');
    expect(w.count).toBe(2);
    expect(w.detail).toMatch(/Only 2 month/);
  });

  it('a closed year or an opening typed by a person → nothing moves', async () => {
    await spends(['2026-04']);
    await sync();
    const co = await company();
    await withFirm(firmId, (tx) => tx.update(deFinancialYears).set({ closed: true }).where(eq(deFinancialYears.tallyCompanyId, co.id)));
    await spends(year(2025));
    await sync();
    expect((await company()).booksBeginFrom).toBe('2026-04-01');
    await withFirm(firmId, async (tx) => {
      await tx.update(deFinancialYears).set({ closed: false }).where(eq(deFinancialYears.tallyCompanyId, co.id));
      const [l] = await tx.select().from(deLedgers).where(eq(deLedgers.tallyCompanyId, co.id)).limit(1);
      await tx.update(deLedgers).set({ openingBalancePaise: 777 as never }).where(eq(deLedgers.id, l!.id));
    });
    await sync();
    expect((await company()).booksBeginFrom).toBe('2026-04-01');
    expect((await warnings())('before_books_begin').detail).toMatch(/typed by a person/);
  });

  it('later trial balance first, then the older year and its trial balance → the older one is the openings, the later one a year-end check', async () => {
    const late = await trialBalance('31-03-2026', 50_000);
    expect((await doc(late)).result?.opening).toBeTruthy();
    await spends(['2026-04']);
    await sync();
    const early = await trialBalance('31-03-2025', 40_000); // its year is not here yet: kept, nothing changed
    expect((await doc(early)).result?.filed).toBe('reference');
    expect(await opening('Cash in Hand')).toBe(5_000_000);
    await spends(year(2025));
    await sync();
    await rework(early);
    await rework(late);
    expect((await company()).booksBeginFrom).toBe('2025-04-01');
    expect(await opening('Cash in Hand')).toBe(4_000_000);
    await sync();
    expect(await posted()).toEqual({ ok: 13, failed: 0 });
    await rework(late);
    const { result } = await doc(late);
    expect(result?.opening).toBeUndefined();
    expect(result?.filed).toBe('reconciled');
    expect(result?.balances?.asOf).toBe('2026-03-31');
    const w = (await warnings())('year_end_difference');
    expect(w.detail).toContain('2026-03-31');
  });

  it('an older trial balance that cannot be used (a group not known) leaves the start and the openings as they were', async () => {
    await trialBalance('31-03-2026', 50_000);
    await spends([...year(2025), '2026-04']);
    const bad = await trialBalance('31-03-2025', 40_000, ['Zxqv Blorp,5,', 'Zxqv Glorp,,5']);
    expect((await doc(bad)).result?.held).toBe(true);
    expect((await company()).booksBeginFrom).toBe('2026-04-01');
    expect(await opening('Cash in Hand')).toBe(5_000_000);
  });
});

describe('mixed files', () => {
  const pdf = (pages: string[]) => new Promise<Buffer>((ok) => {
    const d = new PDFDocument({ autoFirstPage: false }); const out: Buffer[] = [];
    d.on('data', (b: Buffer) => out.push(b)); d.on('end', () => ok(Buffer.concat(out)));
    for (const p of pages) d.addPage().text(p);
    d.end();
  });
  const says = (o: Partial<DocSortResult>) => ({ sort: async () => ({ docType: 'purchase_bill' as const, confidence: 0.9, readable: true, unreadableReason: '', period: '', party: '', summary: '', model: 'mock', costMicroUsd: 0, ...o }) });
  const kids = (id: string) => withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.parentId, id)));

  it('one PDF of bills, a bank statement and a balance sheet → three documents; one taken out is not split again', async () => {
    const parts = [{ from: 1, to: 2, docType: 'purchase_bill' as const }, { from: 3, to: 3, docType: 'bank_statement' as const }, { from: 4, to: 4, docType: 'balance_sheet' as const }];
    const id = await store('old papers.pdf', await pdf(['Bill 1', 'Bill 2', 'Statement', 'Balance Sheet']), 'application/pdf', null);
    expect(await sortDocument(firmId, id, { sorter: says({ parts }) })).toMatchObject({ status: 'unpacked' });
    const out = await kids(id);
    expect(out.map((k) => k.fileName).sort()).toEqual(['Bank statement - page 3 of old papers.pdf', 'Previous year balance sheet - page 4 of old papers.pdf', 'Purchase bill - pages 1-2 of old papers.pdf']);
    const bills = out.find((k) => k.fileName.startsWith('Purchase'))!;
    expect(await sortDocument(firmId, bills.id, { sorter: says({ parts: [{ from: 1, to: 1, docType: 'purchase_bill' }, { from: 2, to: 2, docType: 'bank_statement' }] }) })).toMatchObject({ status: 'sorted' });
  });

  it('pages that do not add up → a person is asked, never a page lost', async () => {
    const id = await store('odd.pdf', await pdf(['a', 'b', 'c']), 'application/pdf', null);
    expect(await sortDocument(firmId, id, { sorter: says({ parts: [{ from: 1, to: 1, docType: 'purchase_bill' }, { from: 3, to: 3, docType: 'bank_statement' }] }) })).toMatchObject({ status: 'needs_check' });
    expect((await doc(id)).reason).toMatch(/different kinds/);
  });

  it('the parts rule: one kind is one document; two bank statements are two', () => {
    expect(mixedParts([{ from: 1, to: 1, docType: 'purchase_bill' }, { from: 2, to: 5, docType: 'purchase_bill' }], 5)).toBeNull();
    expect(mixedParts([{ from: 1, to: 1, docType: 'bank_statement' }, { from: 2, to: 5, docType: 'bank_statement' }], 5)).toHaveLength(2);
    expect(mixedParts(undefined, 5)).toBeNull();
  });

  it('a ZIP inside a ZIP is opened too', async () => {
    const inner = new JSZip().file('bill.csv', 'a,b\n1,2');
    const outer = new JSZip().file('2024.zip', await inner.generateAsync({ type: 'nodebuffer' }));
    const id = await store('all.zip', await outer.generateAsync({ type: 'nodebuffer' }), 'application/zip', null);
    await sortDocument(firmId, id);
    const [zip] = await kids(id);
    expect(await sortDocument(firmId, zip!.id)).toMatchObject({ status: 'unpacked' });
    expect((await kids(zip!.id)).map((k) => k.fileName)).toEqual(['bill.csv']);
  });
});
