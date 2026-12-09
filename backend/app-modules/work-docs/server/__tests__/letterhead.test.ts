import { beforeAll, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { eq, firms, wdLetterheads, withFirm } from '@ledgerlens/db';
import { startHarness, uid, type Harness, type Member } from './harness';
import { DOC_TYPES as UI_TYPES, layoutFor } from '../../ui/modules/workstation/docs/registry';

/**
 * The firm letterhead (Document formats → Letterhead): the demo created on first read from the firm's own name,
 * partner-only edits and logo upload (PNG/JPG ≤ 500 KB), firm separation (RLS), and each document's
 * "Letterhead: On / Off" switch honoured in the PDF (all three kinds) and the statutory .docx.
 */
let h: Harness;
let staff: Member;
let viewer: Member;
let clientId = '';
const FIRM = `Brasswood ${uid('Partners')}`;

// 1x1 PNG.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const norm = (s: string) => s.replace(/\s+/g, '').toUpperCase();

async function pdfText(res: Response): Promise<string> {
  expect(res.status).toBe(200);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: bytes, useSystemFonts: false }).promise;
  let out = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    out += tc.items.map((it) => (it as { str?: string }).str ?? '').join('');
  }
  return norm(out);
}

async function docxText(res: Response): Promise<string> {
  expect(res.status).toBe(200);
  const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
  const xml = await zip.file('word/document.xml')!.async('string');
  return norm(xml.replace(/<[^>]+>/g, ''));
}

const letterhead = {
  firm_name: FIRM, tagline: 'Chartered Accountants', address_line1: '12 Brass Lane', address_line2: 'Ledger Park',
  city: 'Pune', state: 'Maharashtra', pin: '411001', phone: '+91 98765 43210', email: 'office@brasswood.test',
  website: 'brasswood.test', gstin: '27AAAAA0000A1Z5', pan: 'AAAAA0000A',
};

beforeAll(async () => {
  h = await startHarness();
  staff = await h.member('staff');
  viewer = await h.member('viewer');
  clientId = (await h.client('Ravi Textiles')).id;
  await withFirm(h.firmId, (tx) => tx.update(firms).set({ gstin: '27ZZZZZ9999Z1Z9' }).where(eq(firms.id, h.firmId)));
});

describe('letterhead', () => {
  it('is created on first read as the ABC demo with the firm GSTIN, placeholders elsewhere, no logo', async () => {
    const r = await h.api('/api/letterhead', { as: viewer });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const lh = r.body.data;
    expect(lh.firm_name).toBe('ABC Accounting Solutions');
    expect(lh.gstin).toBe('27ZZZZZ9999Z1Z9');
    expect(lh.phone).toBe('+91 00000 00000');
    expect(lh.email).toBe('you@yourfirm.com');
    expect(lh.address_line1).toBe('Your address line 1');
    expect(lh.has_logo).toBe(false);
    expect(lh.logo_url).toBeNull();
    // A second read does not create another row.
    await h.api('/api/letterhead');
    const rows = await withFirm(h.firmId, (tx) => tx.select({ id: wdLetterheads.id }).from(wdLetterheads));
    expect(rows).toHaveLength(1);
  });

  it('a partner edits it and reads it back; staff and viewers may not', async () => {
    expect((await h.api('/api/letterhead', { method: 'PUT', body: letterhead, as: staff })).status).toBe(403);
    expect((await h.api('/api/letterhead', { method: 'PUT', body: letterhead, as: viewer })).status).toBe(403);
    expect((await h.api('/api/letterhead', { method: 'PUT', body: { ...letterhead, firm_name: ' ' } })).status).toBe(400);
    const put = await h.api('/api/letterhead', { method: 'PUT', body: letterhead });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const back = (await h.api('/api/letterhead', { as: viewer })).body.data;
    for (const [k, v] of Object.entries(letterhead)) expect(back[k], k).toBe(v);
  });

  it('takes a PNG logo, serves it, removes it; rejects an image over 500 KB or not an image', async () => {
    const big = `data:image/png;base64,${Buffer.concat([Buffer.from(PNG.split(',')[1]!, 'base64'), Buffer.alloc(501 * 1024)]).toString('base64')}`;
    const tooLarge = await h.api('/api/letterhead/logo', { method: 'POST', body: { data_url: big } });
    expect(tooLarge.status).toBe(422);
    expect(tooLarge.body.error.code).toBe('too_large');
    const notImage = await h.api('/api/letterhead/logo', { method: 'POST', body: { data_url: `data:image/png;base64,${Buffer.from('hello').toString('base64')}` } });
    expect(notImage.status).toBe(422);
    expect((await h.api('/api/letterhead/logo', { method: 'POST', body: { data_url: PNG }, as: staff })).status).toBe(403);

    const up = await h.api('/api/letterhead/logo', { method: 'POST', body: { data_url: PNG } });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.data.has_logo).toBe(true);
    expect(up.body.data.logo_url).toMatch(/^\/api\/work-docs\/letterhead\/logo\?v=\d+$/);
    const img = await h.raw('/api/letterhead/logo', { as: viewer });
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');

    const del = await h.api('/api/letterhead/logo', { method: 'DELETE' });
    expect(del.body.data.has_logo).toBe(false);
    expect((await h.raw('/api/letterhead/logo')).status).toBe(404);
    // Put it back so the PDFs below draw it too.
    await h.api('/api/letterhead/logo', { method: 'POST', body: { data_url: PNG } });
  });

  it('each firm has its own (RLS)', async () => {
    const other = await startHarness();
    const theirs = (await other.api('/api/letterhead')).body.data;
    expect(theirs.firm_name).toBe('ABC Accounting Solutions');
    expect(theirs.has_logo).toBe(false);
    const visible = await withFirm(other.firmId, (tx) => tx.select({ firmId: wdLetterheads.firmId }).from(wdLetterheads));
    expect(visible.map((r) => r.firmId)).toEqual([other.firmId]);
  });
});

describe('the Letterhead switch', () => {
  it('statutory document: On prints the firm letterhead in the PDF and .docx; Off leaves it out', async () => {
    const t = UI_TYPES.find((x) => x.id === 'noc-gst')!;
    const make = async (layout: object) => (await h.api('/api/workstation-docs', {
      method: 'POST',
      body: {
        doc_type: t.id, title: 'NOC', client_id: clientId, lead_id: null, doc_date: '2026-06-15',
        field_values: { company_name: 'Ravi Textiles Private Limited' }, block_config: t.blocks(), layout_config: layout,
      },
    })).body.data;
    const on = await make(layoutFor(t));
    const off = await make({ ...layoutFor(t), letterhead: false });

    const onPdf = await pdfText(await h.raw(`/api/workstation-docs/${on.id}/pdf`));
    expect(onPdf).toContain(norm(FIRM));
    expect(onPdf).toContain(norm('office@brasswood.test'));
    const offPdf = await pdfText(await h.raw(`/api/workstation-docs/${off.id}/pdf`));
    expect(offPdf).not.toContain(norm(FIRM));
    expect(offPdf).not.toContain(norm('office@brasswood.test'));
    expect(offPdf).toContain(norm('No objection'));

    const onDocx = await docxText(await h.raw(`/api/workstation-docs/${on.id}/docx`));
    expect(onDocx).toContain(norm(FIRM));
    const offDocx = await docxText(await h.raw(`/api/workstation-docs/${off.id}/docx`));
    expect(offDocx).not.toContain(norm(FIRM));
  });

  it('quotation: the company header follows the firm letterhead; Off removes it from the PDF', async () => {
    const make = async (enabled: boolean) => (await h.api('/api/quotations', {
      method: 'POST',
      body: {
        client_id: clientId, subject: 'Annual compliance', quote_date: '2026-06-01', valid_until: '2099-06-30',
        place_of_supply: 'Maharashtra', template_id: 'gst-line-item',
        items: [{ description: 'GST returns', quantity_centi: 100, unit_rate_paise: 1500_00, gst_rate_percent: 18 }],
        block_config: [
          { key: 'company_header', id: 'company_header', enabled },
          { key: 'quotation_title', id: 'quotation_title', enabled: true },
          { key: 'fee_table', id: 'fee_table', enabled: true },
        ],
      },
    })).body.data;
    const on = await make(true);
    const off = await make(false);
    const onPdf = await pdfText(await h.raw(`/api/quotations/${on.id}/pdf`));
    expect(onPdf).toContain(norm(FIRM));
    expect(onPdf).toContain(norm('+91 98765 43210'));
    const offPdf = await pdfText(await h.raw(`/api/quotations/${off.id}/pdf`));
    expect(offPdf).not.toContain(norm(FIRM));
    expect(offPdf).toContain('QUOTATION');
  });

  it('engagement letter (classic and Word template): Off removes the letterhead from the PDF', async () => {
    const make = async (templateId: string, enabled: boolean) => (await h.api('/api/engagement-letters', {
      method: 'POST',
      body: {
        client_id: clientId, subject: 'Engagement for accounting services', letter_date: '2026-04-05', template_id: templateId,
        signatory_name: 'A. Partner', fee_items: [{ service: 'Bookkeeping', frequency: 'Monthly', amount_paise: 500000 }],
        block_config: [
          { id: 'lh', key: 'letterhead', enabled },
          { id: 'p1', key: 'paragraph', enabled: true, lines: [{ id: 'l1', kind: 'p', align: 'left', indent: 0, html: 'Dear Sir, thank you.' }] },
        ],
      },
    })).body.data;
    for (const tpl of ['standard', 'bookkeeping']) {
      const on = await make(tpl, true);
      const off = await make(tpl, false);
      const onPdf = await pdfText(await h.raw(`/api/engagement-letters/${on.id}/pdf`));
      expect(onPdf, tpl).toContain(norm(FIRM));
      const offPdf = await pdfText(await h.raw(`/api/engagement-letters/${off.id}/pdf`));
      expect(offPdf, tpl).not.toContain(norm(FIRM));
      expect(offPdf, tpl).toContain(norm('thank you'));
    }
  });
});
