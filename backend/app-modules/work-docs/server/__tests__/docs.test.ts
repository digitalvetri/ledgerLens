import { beforeAll, describe, expect, it } from 'vitest'
import { startHarness, uid, type Harness } from './harness'
import { DOC_TYPES as UI_TYPES, layoutFor } from '../../ui/modules/workstation/docs/registry'
import { DOC_TYPES } from '../docs/types'

/**
 * Document formats → statutory documents (AuditOS modules/docs): every card's template saves, finalises and
 * exports as a real PDF and .docx; codes, counts, the draft/final/archived clock, duplicate, delete, roles and
 * firm separation (RLS).
 */
let h: Harness
let clientId = ''

const body = (typeId: string, extra: Record<string, unknown> = {}) => {
  const t = UI_TYPES.find((x) => x.id === typeId)!
  return {
    doc_type: typeId,
    title: `${t.name} — test`,
    client_id: clientId,
    lead_id: null,
    doc_date: '2026-06-15',
    field_values: { company_name: 'Ravi Textiles Private Limited', director_name: 'Anita Rao', din: '01234567', meeting_date: '2026-06-10' },
    block_config: t.blocks(),
    layout_config: layoutFor(t),
    ...extra,
  }
}

beforeAll(async () => {
  h = await startHarness()
  clientId = (await h.client(uid('Ravi Textiles'))).id
})

describe('statutory documents', () => {
  it('the server and the screens name the same document types', () => {
    expect(UI_TYPES.map((t) => t.id).sort()).toEqual([...DOC_TYPES].sort())
  })

  it('every type saves from its template, finalises, and exports a valid PDF and .docx', async () => {
    for (const t of UI_TYPES) {
      const c = await h.api('/api/workstation-docs', { method: 'POST', body: body(t.id) })
      expect(c.status, `${t.id}: ${JSON.stringify(c.body)}`).toBe(201)
      const d = c.body.data
      expect(d.doc_code).toMatch(/^DOC-2026-\d{4}$/)
      expect(d.status).toBe('draft')
      expect(d.party_name).toBeTruthy()

      const fin = await h.api(`/api/workstation-docs/${d.id}/finalise`, { method: 'POST' })
      expect(fin.status, t.id).toBe(200)
      expect(fin.body.data.status).toBe('final')
      expect(fin.body.data.finalised_at).toBeTruthy()

      const pdf = await h.raw(`/api/workstation-docs/${d.id}/pdf`)
      expect(pdf.status, t.id).toBe(200)
      expect(pdf.headers.get('content-type')).toBe('application/pdf')
      const pb = Buffer.from(await pdf.arrayBuffer())
      expect(pb.subarray(0, 5).toString(), t.id).toBe('%PDF-')
      expect(pb.subarray(-6).toString()).toContain('%%EOF')

      const docx = await h.raw(`/api/workstation-docs/${d.id}/docx`)
      expect(docx.status, t.id).toBe(200)
      const db = Buffer.from(await docx.arrayBuffer())
      // A .docx is a zip (PK header) whose directory names word/document.xml.
      expect(db.subarray(0, 2).toString(), t.id).toBe('PK')
      expect(db.includes(Buffer.from('word/document.xml')), t.id).toBe(true)
      expect(db.length, t.id).toBeGreaterThan(2000)
    }
  }, 120_000)

  it('codes run per year; counts per type are what the cards show', async () => {
    const before = (await h.api('/api/workstation-docs/counts')).body.data.counts
    const a = await h.api('/api/workstation-docs', { method: 'POST', body: body('consent-letter') })
    const b = await h.api('/api/workstation-docs', { method: 'POST', body: body('consent-letter', { doc_date: '2027-01-05' }) })
    expect(Number(a.body.data.doc_code.slice(-4))).toBeGreaterThan(1)
    expect(b.body.data.doc_code).toBe('DOC-2027-0001')
    const after = (await h.api('/api/workstation-docs/counts')).body.data.counts
    expect(after['consent-letter']).toBe((before['consent-letter'] ?? 0) + 2)
    const list = await h.api('/api/workstation-docs?doc_type=consent-letter')
    expect(list.body.data.total).toBe(after['consent-letter'])
  })

  it('a final document is frozen until reopened; type cannot change; duplicate gives a draft; delete hides it', async () => {
    const c = (await h.api('/api/workstation-docs', { method: 'POST', body: body('board-resolution-appointment') })).body.data
    const saved = await h.api(`/api/workstation-docs/${c.id}`, { method: 'PUT', body: body('board-resolution-appointment', { title: 'Edited title' }) })
    expect(saved.body.data.title).toBe('Edited title')
    expect((await h.api(`/api/workstation-docs/${c.id}`, { method: 'PUT', body: body('consent-letter') })).status).toBe(400)
    await h.api(`/api/workstation-docs/${c.id}/finalise`, { method: 'POST' })
    expect((await h.api(`/api/workstation-docs/${c.id}`, { method: 'PUT', body: body('board-resolution-appointment') })).status).toBe(400)
    expect((await h.api(`/api/workstation-docs/${c.id}/reopen`, { method: 'POST' })).body.data.status).toBe('draft')
    const dup = await h.api(`/api/workstation-docs/${c.id}/duplicate`, { method: 'POST' })
    expect(dup.status).toBe(201)
    expect(dup.body.data.title).toBe('Edited title (copy)')
    expect(dup.body.data.status).toBe('draft')
    expect((await h.api(`/api/workstation-docs/${c.id}/archive`, { method: 'POST' })).body.data.status).toBe('archived')
    expect((await h.api(`/api/workstation-docs/${c.id}`, { method: 'DELETE' })).status).toBe(204)
    expect((await h.api(`/api/workstation-docs/${c.id}`)).status).toBe(404)
  })

  it('search finds by client name; a document may have no party; leads are refused', async () => {
    const none = await h.api('/api/workstation-docs', { method: 'POST', body: body('noc-gst', { client_id: null }) })
    expect(none.status).toBe(201)
    expect(none.body.data.party_name).toBeNull()
    const lead = await h.api('/api/workstation-docs', { method: 'POST', body: body('noc-gst', { client_id: null, lead_id: 'lead-1' }) })
    expect(lead.status).toBe(400)
    const found = await h.api('/api/workstation-docs?q=Ravi%20Textiles')
    expect(found.body.data.total).toBeGreaterThan(0)
    expect(found.body.data.items.every((d: { party_name: string }) => d.party_name.startsWith('Ravi Textiles'))).toBe(true)
  })

  it('viewers read but cannot create; staff can', async () => {
    const viewer = await h.member('viewer')
    const staff = await h.member('staff')
    expect((await h.api('/api/workstation-docs', { as: viewer })).status).toBe(200)
    expect((await h.api('/api/workstation-docs', { method: 'POST', body: body('epf-letter'), as: viewer })).status).toBe(403)
    expect((await h.api('/api/workstation-docs', { method: 'POST', body: body('epf-letter'), as: staff })).status).toBe(201)
  })

  it('another firm sees none of it (RLS)', async () => {
    const mine = (await h.api('/api/workstation-docs', { method: 'POST', body: body('lease-deed') })).body.data
    const other = await startHarness()
    expect((await other.api(`/api/workstation-docs/${mine.id}`)).status).toBe(404)
    expect((await other.api(`/api/workstation-docs/${mine.id}/pdf`)).status).toBe(404)
    expect((await other.api('/api/workstation-docs')).body.data.total).toBe(0)
    expect((await other.api('/api/workstation-docs/counts')).body.data.counts).toEqual({})
    // A client of this firm cannot be attached from another firm.
    expect((await other.api('/api/workstation-docs', { method: 'POST', body: body('lease-deed') })).status).toBe(404)
  })
})
