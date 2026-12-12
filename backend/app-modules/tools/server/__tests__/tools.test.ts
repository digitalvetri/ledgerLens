/**
 * Tools & Converters end to end, through the same dispatch the /api/tools route uses: real multipart uploads into
 * object storage, a job per run executed after the request commits, polling, download, the Documents list — plus
 * firm (RLS) and per-member scoping of tool documents.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import sharp from 'sharp';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { eq, sql, toolDocuments, toolJobs, withFirm } from '@ledgerlens/db';
import { runTool, startFirm, waitForJob, type Firm, type Member } from './harness';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const has = (bin: string) => { try { execFileSync('which', [bin], { stdio: 'ignore' }); return true; } catch { return false; } };

async function pdfWith(pages: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pages) doc.addPage([595, 842]).drawText(text, { x: 72, y: 760, size: 14, font });
  return Buffer.from(await doc.save());
}
const pageCount = async (bytes: Buffer) => (await PDFDocument.load(bytes)).getPageCount();

let A: Firm;
let B: Firm;
let staff: Member;
let admin: Member;

beforeAll(async () => {
  A = await startFirm();
  B = await startFirm();
  staff = await A.member('staff');
  admin = await A.member('admin');
});
afterAll(() => undefined);

describe('registry', () => {
  it('lists all 21 tools, each usable by a signed-in member', async () => {
    const r = await A.api('/api/tools', { as: staff });
    expect(r.status).toBe(200);
    expect(r.body.data.tools).toHaveLength(21);
    expect(r.body.data.tools.every((t: { permitted: boolean; implemented: boolean }) => t.permitted && t.implemented)).toBe(true);
    expect(r.body.data.can_see_documents).toBe(true);
  });

  it('an impersonating (read-only) admin may look but not upload', async () => {
    const imp = await A.member('viewer', { impersonating: true });
    const reg = await A.api('/api/tools', { as: imp });
    expect(reg.body.data.tools.every((t: { permitted: boolean }) => !t.permitted)).toBe(true);
    const up = await A.api('/api/tools/uploads?tool_id=merge-pdf', { files: [{ name: 'a.pdf', bytes: await pdfWith(['x']) }], as: imp });
    expect(up.status).toBe(403);
  });
});

describe('conversions (one per family)', () => {
  it('CSV → Excel: typed columns, header detected', async () => {
    const { job } = await runTool(A, 'csv-to-excel', [{ name: 'ledger.csv', bytes: fixture('ledger.csv'), type: 'text/csv' }]);
    expect(job.body.data.status, JSON.stringify(job.body.data)).toBe('completed');
    const out = job.body.data.output;
    expect(out.filename).toBe('ledger.xlsx');
    const dl = await A.api(`/api/tool-documents/${out.id}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-disposition')).toContain('attachment');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(dl.bytes as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    expect(ws.rowCount).toBeGreaterThan(1);
    expect(job.body.data.meta.has_header).toBe(true);
  });

  it('Merge PDF: pages of every file, in the order given', async () => {
    const one = await pdfWith(['first-1', 'first-2']);
    const two = await pdfWith(['second-1']);
    const { job } = await runTool(A, 'merge-pdf', [{ name: 'one.pdf', bytes: one }, { name: 'two.pdf', bytes: two }]);
    expect(job.body.data.status, JSON.stringify(job.body.data)).toBe('completed');
    expect(job.body.data.output.filename).toBe('one-merged.pdf');
    const dl = await A.api(`/api/tool-documents/${job.body.data.output.id}/download?inline=1`);
    expect(dl.headers.get('content-disposition')).toContain('inline');
    expect(await pageCount(dl.bytes)).toBe(3);
  });

  it('Split PDF: ranges into a ZIP of PDFs', async () => {
    const { job } = await runTool(A, 'split-pdf', [{ name: 'four.pdf', bytes: await pdfWith(['1', '2', '3', '4']) }], { mode: 'ranges', ranges: '1-2, 4' });
    expect(job.body.data.status, JSON.stringify(job.body.data)).toBe('completed');
    const zip = await JSZip.loadAsync((await A.api(`/api/tool-documents/${job.body.data.output.id}/download`)).bytes);
    expect(Object.keys(zip.files).sort()).toEqual(['four-p1-2.pdf', 'four-p4.pdf']);
  });

  it('Image → PDF: one page per image', async () => {
    const png = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#cccccc' } }).png().toBuffer();
    const jpg = await sharp({ create: { width: 300, height: 400, channels: 3, background: '#888888' } }).jpeg().toBuffer();
    const { job } = await runTool(A, 'image-to-pdf', [{ name: 'a.png', bytes: png, type: 'image/png' }, { name: 'b.jpg', bytes: jpg, type: 'image/jpeg' }], { page_size: 'A4', orientation: 'auto' });
    expect(job.body.data.status, JSON.stringify(job.body.data)).toBe('completed');
    expect(await pageCount((await A.api(`/api/tool-documents/${job.body.data.output.id}/download`)).bytes)).toBe(2);
  });

  it.skipIf(!has('soffice'))('Word → PDF via LibreOffice', async () => {
    const { job } = await runTool(A, 'word-to-pdf', [{ name: 'letter.docx', bytes: fixture('letter.docx') }]);
    expect(job.body.data.status, JSON.stringify(job.body.data)).toBe('completed');
    const bytes = (await A.api(`/api/tool-documents/${job.body.data.output.id}/download`)).bytes;
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(await pageCount(bytes)).toBeGreaterThan(0);
  }, 180_000);

  it('Excel → Tally XML (compliance family)', async () => {
    const { job } = await runTool(A, 'excel-to-tally-xml', [{ name: 'tally-vouchers.xlsx', bytes: fixture('compliance/tally-vouchers.xlsx') }], { company_name: 'Test Co' });
    expect(job.body.data.status, JSON.stringify(job.body.data)).toBe('completed');
    const xml = (await A.api(`/api/tool-documents/${job.body.data.output.id}/download`)).bytes.toString('utf8');
    expect(xml).toContain('<ENVELOPE>');
  });
});

describe('job lifecycle', () => {
  it.skipIf(!has('gs'))('queued → completed with an output document, an input/output link and an audit trail', async () => {
    const up = await A.api('/api/tools/uploads?tool_id=compress-pdf', { files: [{ name: 'c.pdf', bytes: await pdfWith(['compress me']) }] });
    expect(up.status).toBe(201);
    expect(up.body.data.items[0].meta.page_count).toBe(1);
    const created = await A.api('/api/tools/compress-pdf/jobs', { body: { input_document_ids: [up.body.data.items[0].id], options: { level: 'recommended' } } });
    expect(created.status).toBe(202);
    expect(created.body.data.status).toBe('queued');
    const done = await waitForJob(A, created.body.data.id);
    expect(done.body.data.status).toBe('completed');
    expect(done.body.data.progress).toBe(100);
    expect(done.body.data.started_at).toBeTruthy();
    expect(done.body.data.completed_at).toBeTruthy();
    const detail = await A.api(`/api/tool-documents/${done.body.data.output.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.source.id).toBe(up.body.data.items[0].id);
    expect(detail.body.data.jobs.map((j: { id: string }) => j.id)).toContain(created.body.data.id);
    const actions = detail.body.data.audit.map((a: { action: string }) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['tools.upload', 'tools.conversion_started', 'tools.conversion_completed']));
  });

  it('a failure is stored on the job and as a failed document; nothing leaks a password', async () => {
    const up = await A.api('/api/tools/uploads?tool_id=unlock-pdf', { files: [{ name: 'plain.pdf', bytes: await pdfWith(['not locked']) }] });
    const created = await A.api('/api/tools/unlock-pdf/jobs', { body: { input_document_ids: [up.body.data.items[0].id], options: { password: 'secret-pw', authorised: true } } });
    expect(created.status).toBe(202);
    const done = await waitForJob(A, created.body.data.id);
    expect(done.body.data.status).toBe('failed');
    expect(done.body.data.meta.code).toBe('not_encrypted');
    expect(done.body.data.error_message).toMatch(/isn't password-protected/);
    expect(JSON.stringify(done.body.data)).not.toContain('secret-pw');
    const failed = await A.api('/api/tool-documents?status=failed&tool=unlock-pdf');
    expect(failed.body.data.items.length).toBeGreaterThan(0);
    expect(failed.body.data.items[0].status).toBe('failed');
  });

  it('rejects a file the tool does not accept (bytes decide, not the name)', async () => {
    const r = await A.api('/api/tools/uploads?tool_id=merge-pdf', { files: [{ name: 'fake.pdf', bytes: Buffer.from('not a pdf at all, just text') }] });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('unsupported_type');
  });

  it('preview, pages (thumbnails) and delete', async () => {
    const up = await A.api('/api/tools/uploads?tool_id=split-pdf', { files: [{ name: 'p.pdf', bytes: await pdfWith(['a', 'b']) }] });
    const id = up.body.data.items[0].id;
    const pages = await A.api(`/api/tool-documents/${id}/pages`);
    expect(pages.status).toBe(200);
    expect(pages.body.data.page_count).toBe(2);
    if (has('pdftoppm')) {
      const thumb = await A.api(pages.body.data.thumbs[0].url);
      expect(thumb.status).toBe(200);
      expect(thumb.headers.get('content-type')).toBe('image/png');
    }
    const del = await A.api(`/api/tool-documents/${id}`, { method: 'DELETE' });
    expect(del.status).toBe(204);
    expect((await A.api(`/api/tool-documents/${id}`)).status).toBe(404);
  });
});

describe('firm and member scoping of tool documents', () => {
  let ownerDoc = '';
  let staffDoc = '';
  beforeAll(async () => {
    ownerDoc = (await A.api('/api/tools/uploads?tool_id=merge-pdf', { files: [{ name: 'owner.pdf', bytes: await pdfWith(['o']) }] })).body.data.items[0].id;
    staffDoc = (await A.api('/api/tools/uploads?tool_id=merge-pdf', { files: [{ name: 'staff.pdf', bytes: await pdfWith(['s']) }], as: staff })).body.data.items[0].id;
  });

  it('another firm cannot read, download, list or run on a document (404, RLS)', async () => {
    expect((await B.api(`/api/tool-documents/${ownerDoc}`)).status).toBe(404);
    expect((await B.api(`/api/tool-documents/${ownerDoc}/download`)).status).toBe(404);
    const list = await B.api('/api/tool-documents?kind=all');
    expect(list.body.data.items.map((d: { id: string }) => d.id)).not.toContain(ownerDoc);
    const job = await B.api('/api/tools/merge-pdf/jobs', { body: { input_document_ids: [ownerDoc, ownerDoc] } });
    expect(job.status).toBe(404);
  });

  it('the database itself hides the rows from another firm', async () => {
    const asB = await withFirm(B.firmId, (tx) => tx.select().from(toolDocuments).where(eq(toolDocuments.id, ownerDoc)));
    expect(asB).toHaveLength(0);
    const raw = await withFirm(B.firmId, (tx) => tx.execute(sql`select count(*)::int as n from tool_jobs where firm_id = ${A.firmId}`));
    expect((raw[0] as { n: number }).n).toBe(0);
    const asA = await withFirm(A.firmId, (tx) => tx.select().from(toolDocuments).where(eq(toolDocuments.id, ownerDoc)));
    expect(asA).toHaveLength(1);
    // A row cannot be written into another firm either.
    await expect(withFirm(B.firmId, (tx) => tx.insert(toolJobs).values({ firmId: A.firmId, toolId: 'merge-pdf', userId: 'x' }))).rejects.toThrow();
  });

  it('staff see only their own documents; owner and admin see the whole firm', async () => {
    const mine = await A.api('/api/tool-documents?kind=input', { as: staff });
    expect(mine.body.data.scope).toBe('self');
    const ids = mine.body.data.items.map((d: { id: string }) => d.id);
    expect(ids).toContain(staffDoc);
    expect(ids).not.toContain(ownerDoc);
    expect((await A.api(`/api/tool-documents/${ownerDoc}`, { as: staff })).status).toBe(404);

    const all = await A.api('/api/tool-documents?kind=input', { as: admin });
    expect(all.body.data.scope).toBe('organisation');
    expect(all.body.data.items.map((d: { id: string }) => d.id)).toEqual(expect.arrayContaining([ownerDoc, staffDoc]));
    expect(all.body.data.creators.length).toBeGreaterThanOrEqual(2);
  });

  it('only the uploader can run a job on an upload', async () => {
    const r = await A.api('/api/tools/merge-pdf/jobs', { body: { input_document_ids: [staffDoc, staffDoc] } });
    expect(r.status).toBe(404);
  });
});
