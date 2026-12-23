/**
 * Client clarifications sheet: each row finds what it answers and is applied through the normal checks; anything
 * that cannot be applied is listed back with the reason. Nothing is guessed.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { and, clientDocuments, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { fileClarifications } from './processors/clarifications';

let firmId: string;
let clientId: string;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId));
});
afterAll(async () => {
  await closeAppDb();
});

type Doc = typeof clientDocuments.$inferSelect;
async function xlsx(rows: string[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Answers');
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer);
}
async function doc(fileName: string, over: Partial<typeof clientDocuments.$inferInsert> = {}, body: Buffer = Buffer.from("x")): Promise<Doc> {
  const id = randomUUID();
  const key = keys.document(firmId, clientId, id, fileName);
  await putObject(key, body, 'application/octet-stream');
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime: 'application/pdf', bytes: body.length, fileKey: key, status: 'sorted', docType: 'expense_bill', typeSource: 'ai', ...over }));
  return (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;
}
async function answers(rows: string[][]): Promise<Doc> {
  // Created an hour ago: it never waits for other files still being read.
  return doc(`answers-${randomUUID().slice(0, 6)}.xlsx`, { docType: 'client_clarifications', status: 'sorted', createdAt: new Date(Date.now() - 2 * 3_600_000) }, await xlsx(rows));
}
const entry = (documentId: string | null, over: Partial<typeof transactions.$inferInsert> = {}) => withFirm(firmId, async (tx) => (await tx.insert(transactions).values({
  firmId, clientId, shortId: randomUUID().slice(0, 8), source: 'bill', reviewState: 'needs_review', txnStatus: 'success', direction: 'outflow', amountPaise: 50_000,
  txnAt: new Date('2026-10-10T11:00:00+05:30'), partyName: 'Shop', billNo: `B-${randomUUID().slice(0, 4)}`, documentId, ...over,
} as typeof transactions.$inferInsert).returning({ id: transactions.id }))[0]!.id);
const state = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, id))))[0]!;
const docRow = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;

describe('client clarifications', () => {
  it('a sheet with no File / Action columns is held with what it needs', async () => {
    const a = await answers([['Name', 'Value'], ['x', '1']]);
    const out = await fileClarifications(firmId, a);
    expect(out.state).toBe('skipped');
    expect((await docRow(a.id)).result?.held).toBe(true);
    expect(out.note).toMatch(/Action column/);
  });

  it('approve, ignore and an unknown file name, in one sheet', async () => {
    const bill1 = await doc('bill-approve.jpg');
    const e1 = await entry(bill1.id);
    const bill2 = await doc('bill-ignore.jpg');
    const e2 = await entry(bill2.id);
    const a = await answers([
      ['File', 'Action', 'Note'],
      ['bill-approve.jpg', 'approve', ''],
      ['bill-ignore.jpg', 'ignore', 'personal'],
      ['no-such-file.jpg', 'approve', ''],
      ['bill-approve.jpg', '', ''],
    ]);
    const out = await fileClarifications(firmId, a);
    expect(out.state).toBe('entered');
    expect((await state(e1)).reviewState).toBe('approved');
    expect((await state(e2)).reviewState).toBe('rejected');
    expect((await docRow(bill2.id)).result?.filed).toBe('reference');
    expect(out.note).toMatch(/2 answer\(s\) applied/);
    expect(out.note).toMatch(/no uploaded document named "no-such-file.jpg"/);
    expect(out.note).toMatch(/what to do/);
    expect((await docRow(a.id)).result?.held).toBe(true);
  });

  it('approving a document with nothing in Review says so; one already posted is fine', async () => {
    const empty = await doc('nothing-waiting.jpg');
    const posted = await doc('already-posted.jpg');
    await entry(posted.id, { reviewState: 'approved' });
    const out = await fileClarifications(firmId, await answers([['File', 'Action'], ['nothing-waiting.jpg', 'approve'], ['already-posted.jpg', 'approve']]));
    expect(out.note).toMatch(/nothing from this document is waiting in Review/);
    expect(out.note).toMatch(/already posted/);
    void empty;
  });

  it('correct: a held bill is entered again from the values given', async () => {
    const bill = await doc('blurry-bill.jpg', { result: { held: true, note: 'unreadable' } });
    const old = await entry(bill.id, { amountPaise: 1 });
    const out = await fileClarifications(firmId, await answers([['File', 'Action', 'Date', 'Party', 'Amount', 'Head'], ['blurry-bill.jpg', 'correct', '2026-10-12', 'Tea Stall', '450', 'Staff welfare']]));
    expect((await state(old)).reviewState).toBe('rejected');
    const fresh = await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.documentId, bill.id), eq(transactions.modelUsed, 'client clarification'))));
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.amountPaise).toBe(45_000);
    expect(out.note).toMatch(/₹450/);
  });

  it('correct without an amount or a date is not applied', async () => {
    await doc('no-amount.jpg');
    const out = await fileClarifications(firmId, await answers([['File', 'Action', 'Party'], ['no-amount.jpg', 'correct', 'Someone']]));
    expect(out.note).toMatch(/amount is still not known|date is still not known/);
  });

  it('explain: a bank entry by date + amount gets its party; none / several found are reported', async () => {
    const bank = await entry(null, { source: 'statement', reviewState: 'auto_approved', amountPaise: 777_00, txnAt: new Date('2026-11-05T10:00:00+05:30'), narration: 'NEFT XYZ', partyName: null, billNo: null });
    await entry(null, { source: 'statement', reviewState: 'auto_approved', amountPaise: 888_00, txnAt: new Date('2026-11-06T10:00:00+05:30'), billNo: null });
    await entry(null, { source: 'statement', reviewState: 'auto_approved', amountPaise: 888_00, txnAt: new Date('2026-11-07T10:00:00+05:30'), billNo: null });
    const out = await fileClarifications(firmId, await answers([
      ['Date', 'Amount', 'Action', 'Party', 'Head'],
      ['2026-11-05', '777', 'explain', 'Ravi Traders', 'Purchase'],
      ['2026-11-20', '999', 'explain', 'Nobody', ''],
      ['2026-11-04', '888', 'explain', 'Twice', ''],
      ['2026-11-05', '', 'explain', 'No amount', ''],
    ]));
    expect((await state(bank)).partyName).toBe('Ravi Traders');
    expect(out.note).toMatch(/no bank entry of ₹999/);
    expect(out.note).toMatch(/2 bank entries of ₹888/);
  });

  it('explain a loan EMI: interest + principal must add up to the EMI', async () => {
    const emi = await entry(null, { source: 'statement', reviewState: 'auto_approved', amountPaise: 10_000_00, txnAt: new Date('2026-12-05T10:00:00+05:30'), partyName: 'HDFC', billNo: null });
    const bad = await fileClarifications(firmId, await answers([['Date', 'Amount', 'Action', 'Interest', 'Principal'], ['2026-12-05', '10000', 'explain', '3000', '6000']]));
    expect(bad.note).toMatch(/must equal the EMI/);
    await fileClarifications(firmId, await answers([['Date', 'Amount', 'Action', 'Interest'], ['2026-12-05', '10000', 'explain', '3000']]));
    expect((await state(emi)).category).toBe('loan_emi');
  });

  it('waits while other files of the client are still being read (recent answers only)', async () => {
    const reading = await doc('still-reading.pdf', { status: 'reading' });
    const a = await doc('fresh-answers.xlsx', { docType: 'client_clarifications' }, await xlsx([['File', 'Action'], ['x.jpg', 'approve']]));
    const out = await fileClarifications(firmId, a);
    expect(out).toMatchObject({ state: 'skipped', note: 'waiting for the other files' });
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ status: 'sorted', result: { note: 'done' } }).where(eq(clientDocuments.id, reading.id)));
  });
});
