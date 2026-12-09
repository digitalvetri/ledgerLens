import { beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness, type Member } from './harness';

/**
 * Engagement letters + Service master (AuditOS modules/engagement, modules/service-master) on LedgerLens:
 * seeded master, partner-only master edits, letter create/update with fee lines, the status machine,
 * the PDF, role checks and firm separation.
 */
let h: Harness;
let staff: Member;
let viewer: Member;
let clientId = '';

const letterBody = (extra: Record<string, unknown> = {}) => ({
  client_id: clientId,
  subject: 'Engagement for accounting services',
  letter_date: '2026-04-05',
  effective_from: '2026-04-01',
  effective_until: '2027-03-31',
  financial_year: '2026-27',
  template_id: 'standard',
  signatory_name: 'A. Partner',
  fee_items: [
    { service: 'Bookkeeping', frequency: 'Monthly', amount_paise: 500000 },
    { service: 'GST returns', frequency: 'Monthly', amount_paise: 250000 },
  ],
  ...extra,
});

beforeAll(async () => {
  h = await startHarness();
  staff = await h.member('staff');
  viewer = await h.member('viewer');
  clientId = (await h.client('Ravi Textiles')).id;
});

describe('service master', () => {
  it('is seeded with the standard services on first read', async () => {
    const r = await h.api('/api/service-master?include_inactive=1', { as: viewer });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.length).toBeGreaterThan(5);
    expect(r.body.data[0].items.length).toBeGreaterThan(0);
    // A second read does not seed again.
    const again = await h.api('/api/service-master?include_inactive=1');
    expect(again.body.data.length).toBe(r.body.data.length);
  });

  it('the owner adds and edits a service; staff may not', async () => {
    const body = { category: 'Audit', name: 'Stock audit', billing_frequency: 'Yearly', items: [{ kind: 'scope', content: 'Count the stock' }] };
    expect((await h.api('/api/service-master', { method: 'POST', body, as: staff })).status).toBe(403);
    const c = await h.api('/api/service-master', { method: 'POST', body });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body.data.items).toHaveLength(1);
    const u = await h.api(`/api/service-master/${c.body.data.id}`, {
      method: 'PUT',
      body: { ...body, name: 'Stock audit (annual)', items: [{ kind: 'scope', content: 'Count' }, { kind: 'deliverable', content: 'Report' }] },
    });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    expect(u.body.data.name).toBe('Stock audit (annual)');
    expect(u.body.data.items.map((i: { kind: string }) => i.kind)).toEqual(['scope', 'deliverable']);
    expect((await h.api(`/api/service-master/${c.body.data.id}`, { method: 'DELETE' })).status).toBe(204);
  });
});

describe('engagement letters', () => {
  let id = '';

  it('staff create a letter for a client with fee lines; code is EL-YYYY-NNNN', async () => {
    const r = await h.api('/api/engagement-letters', { method: 'POST', body: letterBody(), as: staff });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    id = r.body.data.id;
    expect(r.body.data.letter_code).toMatch(/^EL-2026-\d{4}$/);
    expect(r.body.data.party_name).toBe('Ravi Textiles');
    expect(r.body.data.fee_items.map((f: { amount_paise: number }) => f.amount_paise)).toEqual([500000, 250000]);
    expect(r.body.data.status).toBe('draft');
  });

  it('a viewer cannot create; a letter needs a client', async () => {
    expect((await h.api('/api/engagement-letters', { method: 'POST', body: letterBody(), as: viewer })).status).toBe(403);
    expect((await h.api('/api/engagement-letters', { method: 'POST', body: letterBody({ client_id: null }) })).status).toBe(400);
  });

  it('updates replace the fee lines; list and search find it', async () => {
    const u = await h.api(`/api/engagement-letters/${id}`, {
      method: 'PUT',
      body: letterBody({ subject: 'Revised engagement', fee_items: [{ service: 'Audit', amount_paise: 1000000 }] }),
    });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    expect(u.body.data.subject).toBe('Revised engagement');
    expect(u.body.data.fee_items).toHaveLength(1);
    const bySubject = await h.api('/api/engagement-letters?q=revised');
    expect(bySubject.body.data.items.map((l: { id: string }) => l.id)).toContain(id);
    const byClient = await h.api('/api/engagement-letters?q=ravi');
    expect(byClient.body.data.items.map((l: { id: string }) => l.id)).toContain(id);
  });

  it('draft → sent (frozen) → accepted; accepted cannot be deleted; duplicate makes a new draft', async () => {
    const sent = await h.api(`/api/engagement-letters/${id}/send`, { method: 'POST' });
    expect(sent.body.data.status).toBe('sent');
    expect(sent.body.data.sent_at).toBeTruthy();
    expect((await h.api(`/api/engagement-letters/${id}`, { method: 'PUT', body: letterBody() })).status).toBe(400);
    const acc = await h.api(`/api/engagement-letters/${id}/accept`, { method: 'POST' });
    expect(acc.body.data.status).toBe('accepted');
    expect((await h.api(`/api/engagement-letters/${id}/reopen`, { method: 'POST' })).status).toBe(400);
    expect((await h.api(`/api/engagement-letters/${id}`, { method: 'DELETE' })).status).toBe(409);
    const arch = await h.api(`/api/engagement-letters/${id}/archive`, { method: 'POST' });
    expect(arch.body.data.status).toBe('archived');
    const back = await h.api(`/api/engagement-letters/${id}/unarchive`, { method: 'POST' });
    expect(back.body.data.status).toBe('accepted');
    const dup = await h.api(`/api/engagement-letters/${id}/duplicate`, { method: 'POST' });
    expect(dup.status).toBe(201);
    expect(dup.body.data.status).toBe('draft');
    expect(dup.body.data.letter_code).not.toBe(acc.body.data.letter_code);
  });

  it('serves the PDF (classic and Word-template layouts)', async () => {
    const url = await h.api(`/api/engagement-letters/${id}/pdf-url`, { as: viewer });
    expect(url.body.data.url).toBe(`/api/work-docs/engagement-letters/${id}/pdf`);
    const pdf = await h.api(`/api/engagement-letters/${id}/pdf`, { as: viewer });
    expect(pdf.status).toBe(200);
    expect(String(pdf.body).startsWith('%PDF')).toBe(true);

    const word = await h.api('/api/engagement-letters', {
      method: 'POST',
      body: letterBody({ template_id: 'accounting-compliance', block_config: [{ id: 'b1', type: 'para', lines: [{ text: 'Dear {{client_name}},' }] }] }),
    });
    expect(word.status, JSON.stringify(word.body)).toBe(201);
    const wpdf = await h.api(`/api/engagement-letters/${word.body.data.id}/pdf`);
    expect(wpdf.status).toBe(200);
    expect(String(wpdf.body).startsWith('%PDF')).toBe(true);
  });

  it('coverage reports the best letter per service code', async () => {
    const r = await h.api('/api/engagement-letters', {
      method: 'POST',
      body: letterBody({ service_scopes: [{ code: 'X', name: 'GST', service_code: 'GST_FILING', items: [] }] }),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const cov = await h.api(`/api/service-master/coverage?client_id=${clientId}`);
    expect(cov.status).toBe(200);
    expect(cov.body.data.GST_FILING.status).toBe('draft');
  });

  it("another firm cannot see this firm's letters", async () => {
    const other = await startHarness();
    expect((await other.api(`/api/engagement-letters/${id}`)).status).toBe(404);
    expect((await other.api('/api/engagement-letters')).body.data.total).toBe(0);
    // ...nor use this firm's client.
    expect((await other.api('/api/engagement-letters', { method: 'POST', body: letterBody() })).status).toBe(404);
  });
});
