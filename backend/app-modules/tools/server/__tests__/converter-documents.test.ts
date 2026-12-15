/** Book converter → Documents: its files are saved, listed there only, and nothing but CSV / Excel is taken. */
import { expect, it } from 'vitest'
import { withFirm } from '@ledgerlens/db'
import { makeFirm } from '@ledgerlens/db/testkit'
import { dispatch } from '../lib/dispatch'

it('saves converter files in their own list, apart from the tools and other firms', async () => {
  const a = await makeFirm(); const b = await makeFirm()
  const call = async (f: { firmId: string; ownerId: string }, path: string, body?: FormData, impersonating = false) => {
    const r = await dispatch(new Request(`http://t.local/api${path}`, { method: body ? 'POST' : 'GET', body }), { userId: f.ownerId, firmId: f.firmId, role: 'owner', impersonating }, '127.0.0.1', (fn) => withFirm(f.firmId, fn, { userId: f.ownerId }))
    return { status: r.status, body: await r.json() }
  }
  const form = (tool: string, name: string, data: string | Uint8Array<ArrayBuffer>) => { const x = new FormData(); x.append('tool_id', tool); x.append('files', new Blob([data]), name); return x }
  const made = await call(a, '/tool-documents', form('book-day-book', 'Oct-ledgers.csv', 'name,under\nCash,Cash-in-Hand\n'))
  expect(made.status).toBe(201)
  expect(made.body.data.items[0]).toMatchObject({ filename: 'Oct-ledgers.csv', file_type: 'csv', tool_name: 'Day book / bank book' })
  const list = async (f: typeof a, q: string) => (await call(f, `/tool-documents${q}`)).body.data.count
  expect(await list(a, '?section=book_converter')).toBe(1)
  expect(await list(a, '?section=book_converter&tool=book-sales')).toBe(0)
  expect(await list(a, '')).toBe(0)
  expect(await list(b, '?section=book_converter')).toBe(0)
  expect((await call(a, '/tool-documents', form('book-sales', 'x.html', '<b>x</b>'))).status).toBe(422)
  expect((await call(a, '/tool-documents', form('book-sales', 'Sales.xlsx', 'not a workbook'))).status).toBe(422)
  expect((await call(a, '/tool-documents', form('merge-pdf', 'x.csv', 'a,b'))).status).toBe(400)
  expect((await call(a, '/tool-documents', form('book-sales', 'x.csv', 'a,b'), true)).status).toBe(403)
})
