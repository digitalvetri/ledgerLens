/**
 * Client Documents → payment lists: a row that is already in the Ledger (a bank line) is explained, not entered
 * again; a new one becomes a party payment; an incomplete row is held alone; running it again adds nothing.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, bankStatements, clientDocuments, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { enterDocument } from './processors/document-entries';

let firmId: string;
let clientId: string;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Lens Enterprises' }));
});
afterAll(async () => { await closeAppDb(); });

async function csvDoc(docType: string, rows: string[][]) {
  const id = randomUUID();
  const fileName = `${docType}-${id.slice(0, 4)}.csv`;
  const body = Buffer.from(rows.map((r) => r.join(',')).join('\n'));
  const key = keys.document(firmId, clientId, id, fileName);
  await putObject(key, body, 'text/csv');
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime: 'text/csv', bytes: body.length, fileKey: key, status: 'sorted', docType, typeSource: 'ai' }));
  return id;
}
const all = () => withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId))));

describe('payment lists into the Ledger', () => {
  it('explains a bank line, enters new payments, holds only the incomplete row, and is safe to run again', async () => {
    // A bank statement line that named nobody (it sits in Suspense until explained).
    const [line] = await withFirm(firmId, (tx) => tx.insert(transactions).values({
      firmId, clientId, shortId: randomUUID().slice(0, 8), source: 'statement', reviewState: 'auto_approved', txnStatus: 'success',
      direction: 'inflow', amountPaise: 590_000, txnAt: new Date('2026-11-05T10:00:00+05:30'), narration: 'NEFT CR 0099',
    }).returning({ id: transactions.id }));

    const id = await csvDoc('customer_payments', [
      ['Date', 'Received From', 'Amount', 'Mode', 'Reference', 'Against Invoice'],
      ['04/11/2026', 'Kumar Yarns', '5900', 'NEFT', 'N0099', 'LE/1'],
      ['06/11/2026', 'Velan Mills', '10000', 'Cash', '', ''],
      ['07/11/2026', '', '2500', 'UPI', '', ''],
    ]);
    const r = await enterDocument(firmId, id);
    expect(r).toMatchObject({ state: 'entered', entries: 1 });
    expect(r.note).toMatch(/1 matched to the Ledger/);
    expect(r.note).toMatch(/row 4: party name not given/);

    const rows = await all();
    expect(rows).toHaveLength(2); // the bank line + Velan Mills: nothing doubled
    const explained = rows.find((t) => t.id === line!.id)!;
    expect(explained).toMatchObject({ partyName: 'Kumar Yarns', category: 'customer', billNo: 'LE/1', amountPaise: 590_000 });
    const velan = rows.find((t) => t.partyName === 'Velan Mills')!;
    expect(velan).toMatchObject({ direction: 'inflow', payMode: 'cash', category: 'customer', reviewState: 'auto_approved', documentId: id });

    // Running it again adds nothing.
    await withFirm(firmId, (tx) => tx.update(clientDocuments).set({ result: null }).where(eq(clientDocuments.id, id)));
    await enterDocument(firmId, id);
    expect(await all()).toHaveLength(2);
  });

  it('an advances register keeps advances apart (never income / expense) and holds a row with no side', async () => {
    const id = await csvDoc('advances', [
      ['Date', 'Party', 'Type', 'Amount', 'Mode'],
      ['10/11/2026', 'Ramco Cotton', 'Advance paid', '50000', 'Cash'],
      ['11/11/2026', 'Somebody', '', '1000', 'Cash'],
    ]);
    const r = await enterDocument(firmId, id);
    expect(r).toMatchObject({ entries: 1 });
    expect(r.note).toMatch(/whether it was received from a customer or paid to a supplier/);
    const ramco = (await all()).find((t) => t.partyName === 'Ramco Cotton')!;
    expect(ramco).toMatchObject({ direction: 'outflow', category: 'supplier_advance', amountPaise: 5_000_000 });
  });

  it('a bank payment is never entered from the record: it waits for the statement, then is matched (or held if absent)', async () => {
    const id = await csvDoc('supplier_payments', [
      ['Date', 'Paid To', 'Amount', 'Mode', 'Reference'],
      ['20/11/2026', 'Sri Vel Engineering', '23600', 'NEFT', 'N7781'],
      ['21/11/2026', 'Arun Packaging', '4130', 'UPI', ''],
    ]);
    const before = (await all()).length;
    const r = await enterDocument(firmId, id);
    expect(r).toMatchObject({ entries: 0 });
    expect(r.note).toMatch(/2 waiting for the bank statement/);
    expect((await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!.result).toMatchObject({ pending: true });
    expect(await all()).toHaveLength(before);

    // The November statement arrives: one payment is on it, the other is not.
    await withFirm(firmId, async (tx) => {
      await tx.insert(bankStatements).values({ firmId, clientId, bankName: 'Test Bank', fileKey: `t/${randomUUID()}`, fileName: 'nov.pdf', source: 'upload', parseStatus: 'parsed', periodStart: new Date('2026-11-01T00:00:00+05:30'), periodEnd: new Date('2026-11-30T23:59:00+05:30') });
      await tx.insert(transactions).values({ firmId, clientId, shortId: randomUUID().slice(0, 8), source: 'statement', reviewState: 'auto_approved', txnStatus: 'success', direction: 'outflow', amountPaise: 2_360_000, txnAt: new Date('2026-11-20T11:00:00+05:30'), narration: 'NEFT DR N7781' });
    });
    const again = await enterDocument(firmId, id);
    expect(again).toMatchObject({ entries: 0 });
    expect(again.note).toMatch(/1 matched to the Ledger/);
    expect(again.note).toMatch(/Arun Packaging .* is not on the bank statement/);
    expect(await all()).toHaveLength(before + 1); // only the statement line: nothing doubled
    expect((await all()).find((t) => t.amountPaise === 2_360_000)).toMatchObject({ partyName: 'Sri Vel Engineering', category: 'supplier' });
  });
});
