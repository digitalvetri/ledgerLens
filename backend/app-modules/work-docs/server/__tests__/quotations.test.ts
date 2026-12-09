import { beforeAll, describe, expect, it } from 'vitest';
import { eq, firms, withFirm } from '@ledgerlens/db';
import { startHarness, uid, type Harness, type Member } from './harness';

/**
 * Quotations (AuditOS modules/quotation): totals derived from the lines, the status machine, revise, summary,
 * seeded templates, the PDF, permissions and firm separation.
 */
let h: Harness;
let clientId = '';
let viewer: Member;

const body = (extra: Record<string, unknown> = {}) => ({
  client_id: clientId,
  subject: uid('Annual compliance'),
  quote_date: '2026-06-01',
  valid_until: '2099-06-30',
  place_of_supply: 'Tamil Nadu',
  discount_paise: 1000_00,
  items: [
    { description: 'GST returns', quantity_centi: 1200, unit_rate_paise: 1500_00, gst_rate_percent: 18, frequency: 'Monthly' },
    { description: 'Income tax return', quantity_centi: 100, unit_rate_paise: 5000_00, discount_percent: 10, gst_rate_percent: 18 },
  ],
  work_sections: [{ title: 'GST', description: 'Monthly filings', items: ['GSTR-1', 'GSTR-3B'] }],
  ...extra,
});

beforeAll(async () => {
  h = await startHarness();
  clientId = (await h.client('Ravi Textiles')).id;
  viewer = await h.member('viewer');
  // The firm's GSTIN decides intra vs inter-state: Tamil Nadu (33).
  await withFirm(h.firmId, (tx) => tx.update(firms).set({ gstin: '33AABCR1234A1Z5' }).where(eq(firms.id, h.firmId)));
});

describe('quotations', () => {
  it('seeds the two templates on first read', async () => {
    const r = await h.api('/api/quotations/templates');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.items.map((t: { id: string }) => t.id)).toEqual(['compliance', 'gst-line-item']);
  });

  it('creates with totals derived from the lines (intra-state: CGST + SGST)', async () => {
    const r = await h.api('/api/quotations', { method: 'POST', body: body() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const q = r.body.data;
    expect(q.quotation_code).toMatch(/^QT-2026-\d{4}$/);
    // 12 × 1500 = 18000; 5000 − 10% = 4500 → subtotal 22500; less 1000 discount → taxable 21500.
    expect(q.subtotal_paise).toBe(22500_00);
    expect(q.discount_paise).toBe(1000_00);
    expect(q.taxable_paise).toBe(21500_00);
    expect(q.is_inter_state).toBe(false);
    expect(q.cgst_paise + q.sgst_paise).toBe(3870_00);
    expect(q.igst_paise).toBe(0);
    expect(q.total_paise).toBe(25370_00);
    expect(q.items).toHaveLength(2);
    expect(q.items[0].amount_paise).toBe(18000_00);
    expect(q.work_sections[0].items.map((i: { content: string }) => i.content)).toEqual(['GSTR-1', 'GSTR-3B']);
    expect(q.party_name).toBe('Ravi Textiles');
    expect(q.status).toBe('draft');
  });

  it('another state is IGST', async () => {
    const r = await h.api('/api/quotations', { method: 'POST', body: body({ place_of_supply: 'Karnataka' }) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data.is_inter_state).toBe(true);
    expect(r.body.data.igst_paise).toBe(3870_00);
    expect(r.body.data.cgst_paise).toBe(0);
  });

  it('send → accept; reject needs a reason; revise copies into a new draft; summary counts', async () => {
    const a = (await h.api('/api/quotations', { method: 'POST', body: body() })).body.data;
    const b = (await h.api('/api/quotations', { method: 'POST', body: body() })).body.data;

    // Edit a draft: lines replaced wholesale, totals recomputed.
    const put = await h.api(`/api/quotations/${a.id}`, { method: 'PUT', body: body({ items: [{ description: 'Audit', unit_rate_paise: 10000_00, gst_rate_percent: 18 }], discount_paise: 0 }) });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.data.items).toHaveLength(1);
    expect(put.body.data.total_paise).toBe(11800_00);

    expect((await h.api(`/api/quotations/${a.id}/accept`, { method: 'POST' })).status).toBe(400);
    expect((await h.api(`/api/quotations/${a.id}/send`, { method: 'POST' })).body.data.status).toBe('sent');
    // A sent quotation is frozen.
    expect((await h.api(`/api/quotations/${a.id}`, { method: 'PUT', body: body() })).status).toBe(400);
    expect((await h.api(`/api/quotations/${a.id}/accept`, { method: 'POST' })).body.data.status).toBe('accepted');

    await h.api(`/api/quotations/${b.id}/send`, { method: 'POST' });
    expect((await h.api(`/api/quotations/${b.id}/reject`, { method: 'POST', body: { reason: '' } })).status).toBe(400);
    const rej = await h.api(`/api/quotations/${b.id}/reject`, { method: 'POST', body: { reason: 'Fee too high' } });
    expect(rej.body.data.status).toBe('rejected');
    expect(rej.body.data.rejection_reason).toBe('Fee too high');

    const rev = await h.api(`/api/quotations/${b.id}/revise`, { method: 'POST' });
    expect(rev.status, JSON.stringify(rev.body)).toBe(201);
    expect(rev.body.data.id).not.toBe(b.id);
    expect(rev.body.data.status).toBe('draft');
    expect(rev.body.data.total_paise).toBe(b.total_paise);
    expect(rev.body.data.work_sections).toHaveLength(1);

    const s = (await h.api('/api/quotations/summary')).body.data;
    expect(s.accepted).toBe(1);
    expect(s.rejected).toBe(1);
    expect(s.accepted_value_paise).toBe(11800_00);
    expect(s.draft).toBeGreaterThanOrEqual(3);

    const list = await h.api('/api/quotations?q=Ravi');
    expect(list.body.data.total).toBeGreaterThanOrEqual(5);
    // Only a draft can be deleted.
    expect((await h.api(`/api/quotations/${a.id}`, { method: 'DELETE' })).status).toBe(400);
    expect((await h.api(`/api/quotations/${rev.body.data.id}`, { method: 'DELETE' })).status).toBe(204);
  });

  it('the PDF is a real PDF', async () => {
    const q = (await h.api('/api/quotations', { method: 'POST', body: body() })).body.data;
    const link = await h.api(`/api/quotations/${q.id}/pdf-url`);
    expect(link.body.data.url).toBe(`/api/work-docs/quotations/${q.id}/pdf`);
    const pdf = await h.api(`/api/quotations/${q.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(String(pdf.body).startsWith('%PDF-')).toBe(true);
  });

  it('a viewer reads but cannot create; a quotation needs a client', async () => {
    expect((await h.api('/api/quotations', { as: viewer })).status).toBe(200);
    expect((await h.api('/api/quotations', { method: 'POST', body: body(), as: viewer })).status).toBe(403);
    expect((await h.api('/api/quotations', { method: 'POST', body: body({ client_id: null }) })).status).toBe(400);
  });

  it('another firm cannot see it', async () => {
    const q = (await h.api('/api/quotations', { method: 'POST', body: body() })).body.data;
    const other = await startHarness();
    expect((await other.api(`/api/quotations/${q.id}`)).status).toBe(404);
    expect((await other.api('/api/quotations')).body.data.total).toBe(0);
    // Nor quote for this firm's client.
    expect((await other.api('/api/quotations', { method: 'POST', body: body() })).status).toBe(404);
  });
});
