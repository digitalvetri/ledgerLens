/**
 * Six-phases Phase 2: documents that reach their existing module — a salary sheet as PDF into Payroll, a handwritten
 * one held for Review, an employee master / pay-head list set up in Payroll without posting, GST portal JSON
 * reconciled without the AI. Checked on the saved document result and the Ledger (no new entries from returns).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeMockPdf } from '@ledgerlens/core/mockpdf';
import type { FactsExtractor } from '@ledgerlens/core/doc-facts';
import { and, clientDocuments, clients, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { enterDocument } from './processors/document-entries';
import { fileGst } from './processors/doc-matching';

let firmId: string;
let clientId: string;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Phase Two Traders' }));
});
afterAll(async () => { await closeAppDb(); });

async function upload(docType: string, fileName: string, body: Buffer, mime: string) {
  const id = randomUUID();
  const key = keys.document(firmId, clientId, id, fileName);
  await putObject(key, body, mime);
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime, bytes: body.length, fileKey: key, status: 'sorted', docType, typeSource: 'ai', sha256: randomUUID().replace(/-/g, '') }));
  return id;
}
const docOf = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;
const entries = async () => (await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId))))).length;
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(',')).join('\n'));

describe('Phase 2: documents reach their module', () => {
  it('a salary register as a PDF posts the month through Payroll', async () => {
    const body = await writeMockPdf({ salary: {
      title: 'Salary for November 2026', handwritten: false, unreadable: [],
      header: ['Emp Code', 'Employee Name', 'Basic', 'HRA', 'Gross', 'Net Pay'],
      rows: [{ cells: ['E1', 'Arun Kumar', '20000', '8000', '28000', '28000'] }, { cells: ['E2', 'Divya S', '15000', '6000', '21000', '21000'] }],
    } });
    const id = await upload('salary', 'salary-nov.pdf', body, 'application/pdf');
    const out = await enterDocument(firmId, id);
    expect(out.state).toBe('entered');
    expect((await docOf(id)).result?.note).toMatch(/Payroll for 2026-11 posted in Books: 2 employee\(s\), gross ₹49,000\.00/);
  });

  it('a handwritten salary sheet waits for Review; nothing posted', async () => {
    const body = await writeMockPdf({ salary: { title: 'Salary Dec 2026', handwritten: true, header: ['Name', 'Salary'], rows: [{ cells: ['Arun', '20000'] }], unreadable: [] } });
    const id = await upload('salary', 'salary-dec-hand.pdf', body, 'application/pdf');
    expect((await enterDocument(firmId, id)).state).toBe('skipped');
    expect((await docOf(id)).result).toMatchObject({ held: true, note: expect.stringMatching(/^Review: a handwritten salary sheet/) });
  });

  it('an employee master with no month sets up employees, posts nothing', async () => {
    const id = await upload('salary', 'employee-master.csv', csv([
      ['Emp Code', 'Employee Name', 'Designation', 'Date of Joining', 'UAN', 'PAN'],
      ['E3', 'Meena R', 'Accountant', '01-06-2026', '100200300400', 'ABCDE1234F'],
    ]), 'text/csv');
    expect((await enterDocument(firmId, id)).state).toBe('entered');
    expect((await docOf(id)).result?.note).toMatch(/Employee master set up in Payroll: 1 employee\(s\).*No payroll posted/);
  });

  it('a pay-head list sets up the heads Payroll knows and lists the rest', async () => {
    const id = await upload('salary', 'pay-heads.csv', csv([
      ['Pay Head', 'Type'], ['Basic', 'Earning'], ['Conveyance Allowance', 'Earning'], ['Gizmo Pay', 'Earning'], ['PF', 'Earning'],
    ]), 'text/csv');
    await enterDocument(firmId, id);
    const note = (await docOf(id)).result?.note ?? '';
    expect(note).toMatch(/Pay heads: 1 set up in Payroll, 1 already there/); // Basic exists from the November payroll
    expect(note).toMatch(/not set up \(not a pay head Payroll knows.*Gizmo Pay/);
    expect(note).toMatch(/type on the list does not match the head.*PF \(Earning\)/);
  });

  it('GSTR-2B portal JSON is reconciled from the file itself (no AI), and makes no entry', async () => {
    const before = await entries();
    const j = { data: { gstin: '33AAACL1234F1Z5', rtnprd: '112026', docdata: { b2b: [{ ctin: '33AAAFR1111A1Z1', trdnm: 'Ravi Traders', inv: [{ inum: 'RT/9', dt: '05-11-2026', val: 5900, rev: 'N', itcavl: 'Y', items: [{ txval: 5000, cgst: 450, sgst: 450 }] }] }] } } };
    const id = await upload('gst_2b', 'returns_R2B_112026.json', Buffer.from(JSON.stringify(j)), 'application/json');
    const noAi: FactsExtractor = { read: async () => { throw new Error('the AI must not be called for portal JSON'); } };
    await fileGst(firmId, await docOf(id), { facts: noAi });
    const r = (await docOf(id)).result!;
    expect(r).toMatchObject({ filed: 'reconciled', recon: { rows: 1, matched: 0 } });
    expect(r.note).toMatch(/GSTR-2B Nov 2026/);
    expect(await entries()).toBe(before);
  });

  it("another business's GSTR-2B is held, with nothing compared or changed", async () => {
    const before = await entries();
    const [was] = await withFirm(firmId, (tx) => tx.select({ gstin: clients.gstin }).from(clients).where(eq(clients.id, clientId)));
    const setGstin = (gstin: string | null) => withFirm(firmId, (tx) => tx.update(clients).set({ gstin }).where(eq(clients.id, clientId)));
    const j = { data: { gstin: '33AAAFR1111A1Z1', rtnprd: '112026', docdata: { b2b: [] } } };
    const id = await upload('gst_2b', 'returns_R2B_wrong.json', Buffer.from(JSON.stringify(j)), 'application/json');
    await setGstin('33AAACL1234F1Z5');
    try {
      expect((await fileGst(firmId, await docOf(id))).state).toBe('skipped');
      const r = (await docOf(id)).result!;
      expect(r).toMatchObject({ held: true, note: expect.stringMatching(/belongs to GSTIN 33AAAFR1111A1Z1, not to/) });
      expect(r.recon).toBeUndefined();
      expect(r.gst2b).toBeUndefined();
    } finally { await setGstin(was!.gstin); }
    expect(await entries()).toBe(before);
  });
});
