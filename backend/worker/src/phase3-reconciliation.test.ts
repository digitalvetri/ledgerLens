/**
 * Six-phases Phase 3: a bank statement's outcome is saved on the client document that carried it (read, or exactly
 * why not); a customer's statement of account is compared with Books bill by bill.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FactsExtractor } from '@ledgerlens/core/doc-facts';
import { bankAccounts, bankStatements, clientDocuments, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { statementIntake } from './processors/statement-intake';
import { filePartyStatement } from './processors/doc-matching';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'core', 'fixtures', 'statements');
let firmId: string;
let clientId: string;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Lens Enterprises' }));
});
afterAll(async () => { await closeAppDb(); });

/** A statement uploaded through Client Documents: the document and its statement row, linked. */
async function statementDoc(buf: Buffer, fileName: string) {
  const statementId = randomUUID(), docId = randomUUID();
  const fileKey = keys.statement(firmId, statementId, fileName);
  await putObject(fileKey, buf, 'application/octet-stream');
  await withFirm(firmId, async (tx) => {
    await tx.insert(bankStatements).values({ id: statementId, firmId, clientId, bankName: 'Unknown', fileKey, fileName, source: 'upload', parseStatus: 'queued', uploadedBy: 'test' });
    await tx.insert(clientDocuments).values({ id: docId, firmId, clientId, fileName, mime: 'text/csv', bytes: buf.length, fileKey, status: 'sorted', docType: 'bank_statement', typeSource: 'ai', statementId });
  });
  return { statementId, docId };
}
const resultOf = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!.result;

describe('Phase 3: statements and statements of account', () => {
  it('a statement that cannot be read says so on its document', async () => {
    const { statementId, docId } = await statementDoc(Buffer.from('hello,world\nnot,a statement'), 'junk.csv');
    await statementIntake(firmId, statementId);
    const r = await resultOf(docId);
    expect(r?.held).toBe(true);
    expect(r?.note).toMatch(/^Bank statement/);
  });

  it('a statement that is read records its lines on its document', async () => {
    await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId, kind: 'bank', bankName: 'ICICI Bank', last4: null }));
    const { statementId, docId } = await statementDoc(readFileSync(join(FIX, 'icici.csv')), 'icici.csv');
    expect(await statementIntake(firmId, statementId)).toMatchObject({ status: 'parsed', inserted: 3 });
    expect(await resultOf(docId)).toMatchObject({ entries: 3, note: expect.stringMatching(/^Bank statement read: 3 new line\(s\)/) });
  });

  it('a customer statement is compared with Books: closing balance and the bills Books holds open', async () => {
    const OPENINGS = '@ledgerlens/modules/data-entry/server/autoOpenings';
    const { fileOpeningBalances } = (await import(OPENINGS)) as { fileOpeningBalances(firmId: string, clientId: string, name: string, sheets: { rows: string[][] }[], kind: string, asOf?: string | null, opening?: boolean, documentId?: string | null): Promise<{ state: string }> };
    const TB = [['Trial Balance as on 31-03-2026'], ['Particulars', 'Debit', 'Credit'], ['Capital Account', '', ''], ['Owner Capital', '', '1,15,000'],
      ['Sundry Debtors', '', ''], ['Kumar Yarns', '15,000', ''], ['HDFC Bank CA 7788', '1,00,000', ''], ['Grand Total', '1,15,000', '1,15,000']];
    expect((await fileOpeningBalances(firmId, clientId, 'Lens Enterprises', [{ rows: TB }], 'trial_balance')).state).toBe('set');
    const LIST = [['Sundry Debtors opening as on 31-03-2026'], ['Party Name', 'Bill No', 'Amount'], ['Kumar Yarns', 'LE/90', '10,000'], ['Kumar Yarns', 'LE/97', '5,000']];
    expect((await fileOpeningBalances(firmId, clientId, 'Lens Enterprises', [{ rows: LIST }], 'debtors', null, true, null)).state).toBe('set');

    const id = randomUUID(), fileName = `soa-${id.slice(0, 4)}.pdf`, key = keys.document(firmId, clientId, id, fileName);
    await putObject(key, Buffer.from('%PDF-1.4 test'), 'application/pdf');
    await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime: 'application/pdf', bytes: 10, fileKey: key, status: 'sorted', docType: 'party_statement', typeSource: 'ai' }));
    const [doc] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id)));
    const facts: FactsExtractor = { read: async (k) => ({ kind: k, model: 'test', costMicroUsd: 0, facts: { party: 'Kumar Yarns', as_of: '30/04/2026', opening: '', closing: '12,000', closing_side: 'party_owes_business', rows: [{ date: '12/02/2026', ref: 'Invoice LE/90', debit: '10,000', credit: '' }] } as never }) };
    await filePartyStatement(firmId, doc!, { facts });
    const note = (await resultOf(id))?.note ?? '';
    expect(note).toMatch(/Books \(Kumar Yarns\) ₹15,000\.00 receivable: differs from their closing balance by ₹3,000\.00/);
    expect(note).toMatch(/open in Books but not on their statement — LE\/97 ₹5,000\.00/);
  });
});
