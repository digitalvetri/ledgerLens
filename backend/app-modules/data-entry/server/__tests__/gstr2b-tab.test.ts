import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { clientDocuments, withFirm, type DocumentResult } from '@ledgerlens/db'
import { startHarness, uid, type Harness } from './harness'

/** Books → GST & Tax → GSTR-2B: the client's uploaded 2B, as the worker checked it. */
let h: Harness
let companyId = ''
let clientId = ''
const get = (from = '2026-11-01', to = '2026-11-30') => h.api(`/api/bookkeeping/companies/${companyId}/gst/gstr2b?from=${from}&to=${to}`)
const row = (o: object) => ({ no: 'P/1', party: 'Acme', gstin: '', date: '2026-11-05', note: false, taxablePaise: 100_000, igstPaise: 0, cgstPaise: 9_000, sgstPaise: 9_000, totalPaise: 118_000, itc: 'yes' as const, reverseCharge: false, state: 'agrees' as const, ledgerPaise: 118_000, ...o })
const doc = (fileName: string, createdAt: string, o: { result?: DocumentResult; status?: string; docType?: string | null; clientId?: string }) =>
  withFirm(h.firmId, (tx) => tx.insert(clientDocuments).values({
    firmId: h.firmId, clientId: o.clientId ?? clientId, fileName, mime: 'application/json', bytes: 1, fileKey: `t/${randomUUID()}`,
    status: (o.status ?? 'sorted') as 'sorted', docType: (o.docType === undefined ? 'gst_2b' : o.docType) as 'gst_2b', result: o.result, createdAt: new Date(createdAt),
  }))

beforeAll(async () => {
  h = await startHarness()
  clientId = (await h.client()).id
  const r = await h.api('/api/bookkeeping/companies', { method: 'POST', body: { name: `2B ${uid()}`, client_id: clientId, books_begin_from: '2026-04-01' } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  companyId = r.body.data.id
})

describe('GSTR-2B tab', () => {
  it('is empty until a 2B is uploaded', async () => {
    expect((await get()).body.data).toEqual({ client_id: clientId, months: [], waiting: [] })
  })

  it('shows the latest file of a month, its credit split, and never another client or month', async () => {
    const other = (await h.client('Other')).id
    await doc('old.json', '2026-12-14T05:00:00Z', { result: { gst2b: { month: '2026-11', rows: [row({ no: 'OLD' })], extra: [] } } })
    await doc('new.json', '2026-12-15T05:00:00Z', { result: { gst2b: { month: '2026-11', extra: ['X/9 Late Filer'], rows: [
      row({}), row({ no: 'P/2', itc: 'no' }), row({ no: 'P/3', reverseCharge: true }), row({ no: 'CN/1', note: true, cgstPaise: -900, sgstPaise: -900 }),
    ] } } })
    await doc('oct.json', '2026-12-15T05:00:00Z', { result: { gst2b: { month: '2026-10', rows: [row({})], extra: [] } } })
    await doc('theirs.json', '2026-12-16T05:00:00Z', { clientId: other, result: { gst2b: { month: '2026-11', rows: [row({ no: 'THEIRS' })], extra: [] } } })
    const d = (await get()).body.data
    expect(d.months).toHaveLength(1)
    expect(d.months[0]).toMatchObject({ month: '2026-11', file_name: 'new.json', available_paise: 16_200, not_available_paise: 18_000, reverse_charge_paise: 18_000, books_itc_paise: 0, not_in_2b: ['X/9 Late Filer'] })
    expect((await get('2026-04-01', '2027-03-31')).body.data.months.map((m: { month: string }) => m.month)).toEqual(['2026-11', '2026-10'])
  })

  it('lists files being read and 2Bs checked before the rows were kept', async () => {
    await doc('GSTR2B_112026.pdf', '2026-12-16T05:00:00Z', { status: 'reading', docType: null })
    await doc('earlier.json', '2026-12-01T05:00:00Z', { result: { note: 'reconciled' } })
    expect((await get()).body.data.waiting).toMatchObject([{ file_name: 'GSTR2B_112026.pdf', state: 'reading' }, { file_name: 'earlier.json', state: 'not_checked' }])
  })
})
