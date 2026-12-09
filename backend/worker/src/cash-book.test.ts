/**
 * Client Documents → cash book: checked first (balance, below zero), then each row once — cash already in the Ledger
 * and bank ↔ cash transfers from the statement are not entered again, a row in the book twice is held.
 */
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, bankAccounts, clientDocuments, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { enterDocument } from './processors/document-entries';

let firmId: string;
let clientId: string;
let cashId: string;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Lens Enterprises' }));
  const [a] = await withFirm(firmId, (tx) => tx.select({ id: bankAccounts.id }).from(bankAccounts).where(and(eq(bankAccounts.clientId, clientId), eq(bankAccounts.kind, 'cash'))));
  cashId = a!.id;
});
afterAll(async () => { await closeAppDb(); });

async function csvDoc(rows: string[][]) {
  const id = randomUUID();
  const fileName = `cash-${id.slice(0, 4)}.csv`;
  const body = Buffer.from(rows.map((r) => r.map((c) => (c.includes(',') ? `"${c}"` : c)).join(',')).join('\n'));
  const key = keys.document(firmId, clientId, id, fileName);
  await putObject(key, body, 'text/csv');
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime: 'text/csv', bytes: body.length, fileKey: key, status: 'sorted', docType: 'cash_book', typeSource: 'ai' }));
  return id;
}
const entriesOf = (documentId: string) => withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.documentId, documentId)));
const entry = (t: Partial<typeof transactions.$inferInsert>) => withFirm(firmId, (tx) => tx.insert(transactions).values({
  firmId, clientId, shortId: randomUUID().slice(0, 8), reviewState: 'auto_approved', txnStatus: 'success', source: 'manual', ...t,
} as typeof transactions.$inferInsert));

describe('cash book into the Ledger', () => {
  it('a cash book that does not add up is held whole, with the row', async () => {
    const id = await csvDoc([['Date', 'Particulars', 'Amount', 'Dr/Cr'], ['01/11/2026', 'Opening balance', '100', 'Dr'], ['02/11/2026', 'Rent', '500', 'Cr']]);
    const r = await enterDocument(firmId, id);
    expect(r.note).toMatch(/below zero on 2026-11-02/);
    expect(await entriesOf(id)).toHaveLength(0);
  });

  it('enters only what is new; tea already in the Ledger, the bank withdrawal from the statement, a doubled row held', async () => {
    await entry({ direction: 'outflow', amountPaise: 15_000, txnAt: new Date('2026-11-01T18:00:00+05:30'), payMode: 'cash', partyName: 'Tea stall' });
    await entry({ direction: 'outflow', amountPaise: 1_000_000, txnAt: new Date('2026-11-04T11:00:00+05:30'), source: 'statement', narration: 'ATM WDL', payMode: 'unknown' });
    const id = await csvDoc([
      ['Date', 'Particulars', 'Receipts', 'Payments'],
      ['01/11/2026', 'Opening Balance', '15,000', ''],
      ['01/11/2026', 'Cash sale', '2,000', ''],
      ['', 'Tea expenses', '', '150'],
      ['03/11/2026', 'Paid to Ramco Cotton for yarn', '', '4,000'],
      ['03/11/2026', 'Paid to Ramco Cotton for yarn', '', '4,000'],
      ['04/11/2026', 'Cash withdrawn from bank', '10,000', ''],
    ]);
    const r = await enterDocument(firmId, id);
    expect(r.note).toMatch(/2 cash entries made · 1 already in the Ledger .* 1 bank ↔ cash transfer.* cash ₹15,000.00 → ₹18,850.00/);
    expect(r.note).toMatch(/row 6: the same entry .* is in the book twice/);
    expect(r.note).toMatch(/opening cash set on the Cash account/);
    const made = await entriesOf(id);
    expect(made.map((t) => [t.direction, t.amountPaise, t.payMode, t.partyName, t.remarks, t.category, t.accountId]).sort()).toEqual([
      ['inflow', 200_000, 'cash', null, 'Cash sale', 'cash_book', cashId],
      ['outflow', 400_000, 'cash', 'Ramco Cotton', 'yarn', 'cash_book', cashId],
    ].sort());
    const [acct] = await withFirm(firmId, (tx) => tx.select().from(bankAccounts).where(and(eq(bankAccounts.id, cashId))));
    expect(Number(acct!.openingBalancePaise)).toBe(1_500_000);

    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result: null }).where(eq(clientDocuments.id, id)));
    await enterDocument(firmId, id);
    expect(await entriesOf(id)).toHaveLength(2); // safe to run again
  });

  it('every sheet of a workbook is read (Oct + Nov), and the same rows sent again as a CSV are not doubled', async () => {
    const { clientId: c2 } = await makeGroup(firmId, { clientName: 'Two Sheet Traders' });
    const wb = new ExcelJS.Workbook();
    const oct = wb.addWorksheet('Oct');
    for (const r of [['Date', 'Particulars', 'Receipts', 'Payments'], ['01/10/2026', 'Opening Balance', '5,000', ''], ['05/10/2026', 'Office tea', '', '300']]) oct.addRow(r);
    const nov = wb.addWorksheet('Nov');
    for (const r of [['Date', 'Particulars', 'Receipts', 'Payments'], ['01/11/2026', 'Opening Balance', '4,700', ''], ['06/11/2026', 'Courier charges', '', '450']]) nov.addRow(r);
    const put = async (fileName: string, body: Buffer, mime: string) => {
      const id = randomUUID();
      const key = keys.document(firmId, c2, id, fileName);
      await putObject(key, body, mime);
      await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId: c2, fileName, mime, bytes: body.length, fileKey: key, status: 'sorted', docType: 'cash_book', typeSource: 'ai' }));
      return id;
    };
    const book = await put('cash book.xlsx', Buffer.from(await wb.xlsx.writeBuffer()), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const r = await enterDocument(firmId, book);
    expect(r.entries).toBe(2); // tea (Oct sheet) + courier (Nov sheet)
    const csv = await put('nov cash.csv', Buffer.from('Date,Particulars,Receipts,Payments\n01/11/2026,Opening Balance,4700,\n06/11/2026,Courier charges,,450\n'), 'text/csv');
    const again = await enterDocument(firmId, csv);
    expect(again.entries).toBe(0);
    expect(again.note).toMatch(/1 already in the Ledger/);
  });
});
