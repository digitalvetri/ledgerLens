import { beforeAll, describe, expect, it } from 'vitest'
import { startHarness, uid, type ApiResult, type Harness, type Member } from './harness'
import { commitBatch, type ClassifiedBatch } from '../services/BookkeepingImportCommitService'
import { deleteMapping, getMapping, saveMapping } from '../services/BookkeepingImportService'

// Ported from AuditOS (bookkeeping/__tests__). Only the setup changed: a Capnero test firm (harness.ts) replaces
// AuditOS's workstation harness; the firm owner stands in for the MD. Every test case and assertion is as in AuditOS.
let prisma!: Harness['prisma']
/** AuditOS ws-harness api(): the response body unwrapped from { data }. */
async function wsApi(path: string, who: Member, opts: { method?: string; body?: unknown } = {}): Promise<ApiResult> {
  const r = await h.api(path, { ...opts, as: who })
  return { status: r.status, body: r.body && typeof r.body === 'object' && 'data' in r.body ? r.body.data : r.body }
}

/**
 * Native books input checks:
 *  - altering a voucher onto another voucher's number is a clean 4xx, not a 500;
 *  - financial years may not overlap;
 *  - bill allocations are positive and never exceed their line;
 *  - an imported foreign-currency invoice keeps its currency, foreign amount and rate.
 */
let h: Harness
let md: Member
let companyId = ''
const L: Record<string, string> = {}
const C = () => `/api/bookkeeping/companies/${companyId}`

async function ledger(name: string, groupName: string) {
  const g = await prisma.bookkeepingGroup.findFirstOrThrow({ where: { tallyCompanyId: companyId, name: groupName } })
  const r = await wsApi(`${C()}/ledgers`, md, { method: 'POST', body: { name, group_id: g.id } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return (r.body.id ?? r.body.data?.id) as string
}

const journal = (date: string, amount: number, extra: Record<string, unknown> = {}, entryExtra: Record<string, unknown> = {}) => ({
  voucher_type_code: 'journal', date, ...extra,
  entries: [
    { ledger_id: L.party, entry_type: 'dr', amount_paise: amount, ...entryExtra },
    { ledger_id: L.sales, entry_type: 'cr', amount_paise: amount },
  ],
})

beforeAll(async () => {
  h = await startHarness()
  prisma = h.prisma
  md = h.owner
  const client = await h.client()
  const c = await wsApi('/api/bookkeeping/companies', md, { method: 'POST', body: { name: uid('Checks Co'), books_begin_from: '2025-04-01', client_id: client.id } })
  expect(c.status, JSON.stringify(c.body)).toBe(201)
  companyId = c.body.id
  L.party = await ledger(uid('Acme Buyer'), 'Sundry Debtors')
  L.sales = await ledger(uid('Export Sales'), 'Sales Accounts')
})

describe('altering a voucher to a number already taken', () => {
  it('answers 409 duplicate_voucher_number and leaves both vouchers as they were', async () => {
    const a = await wsApi(`${C()}/vouchers`, md, { method: 'POST', body: journal('2025-06-01', 1000, { voucher_number: 'J-A' }) })
    const b = await wsApi(`${C()}/vouchers`, md, { method: 'POST', body: journal('2025-06-02', 2000, { voucher_number: 'J-B' }) })
    expect(a.status, JSON.stringify(a.body)).toBe(201)
    expect(b.status).toBe(201)
    const bId = b.body.id ?? b.body.data?.id
    const r = await wsApi(`${C()}/vouchers/${bId}`, md, { method: 'PATCH', body: journal('2025-06-02', 2500, { voucher_number: 'J-A' }) })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.body)).toContain('duplicate_voucher_number')
    const after = await prisma.bookkeepingVoucher.findUniqueOrThrow({ where: { id: bId } })
    expect(after.voucherNumber).toBe('J-B')
    expect(Number(after.grandTotalPaise)).toBe(2000)
    // Keeping its own number is fine.
    expect((await wsApi(`${C()}/vouchers/${bId}`, md, { method: 'PATCH', body: journal('2025-06-02', 2500, { voucher_number: 'J-B' }) })).status).toBe(200)
  })
})

describe('financial years', () => {
  it('refuses a year that overlaps an existing one, and allows the next one', async () => {
    const bad = await wsApi(`${C()}/financial-years`, md, { method: 'POST', body: { label: 'X-overlap', start_date: '2026-01-01', end_date: '2026-12-31' } })
    expect(bad.status).toBe(409)
    expect(JSON.stringify(bad.body)).toContain('overlapping_year')
    expect(await prisma.bookkeepingFinancialYear.count({ where: { tallyCompanyId: companyId, label: 'X-overlap' } })).toBe(0)
    const good = await wsApi(`${C()}/financial-years`, md, { method: 'POST', body: { label: '2026-27', start_date: '2026-04-01', end_date: '2027-03-31' } })
    expect(good.status, JSON.stringify(good.body)).toBe(201)
  })
})

describe('bill allocations', () => {
  it('refuses a negative or zero allocation, and allocations above the line amount', async () => {
    const before = await prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: companyId } })
    for (const allocs of [
      [{ bill_ref: 'INV-1', amount_paise: 99_999_900 }],
      [{ bill_ref: 'INV-1', amount_paise: 60_000 }, { bill_ref: 'INV-2', amount_paise: 50_000 }],
      [{ bill_ref: 'INV-1', amount_paise: -500 }],
      [{ bill_ref: 'INV-1', amount_paise: 0 }],
    ]) {
      const r = await wsApi(`${C()}/vouchers`, md, { method: 'POST', body: journal('2025-07-01', 100_000, {}, { bill_allocations: allocs }) })
      expect(r.status, JSON.stringify(allocs)).toBeGreaterThanOrEqual(400)
      expect(r.status).toBeLessThan(500)
    }
    expect(await prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: companyId } })).toBe(before)
    const ok = await wsApi(`${C()}/vouchers`, md, {
      method: 'POST', body: journal('2025-07-01', 100_000, {}, { bill_allocations: [{ bill_ref: 'INV-1', amount_paise: 60_000 }, { bill_ref: 'INV-2', amount_paise: 40_000 }] }),
    })
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
  })
})

describe('imported foreign-currency invoice', () => {
  it('keeps the currency and rate on the voucher, and the foreign amount on the party line', async () => {
    const number = uid('EXP')
    const batch: ClassifiedBatch = {
      vouchers: [{
        rowNumber: 2, type: 'sales', date: '15/08/2025', invoiceOrBillNo: number, partyName: 'Acme', partyLedgerId: L.party,
        currency: 'USD', foreignAmountMinor: 100_000, exchangeRate: '83.25', totalPaise: 8_325_000, balanced: true,
        entries: [
          { side: 'dr', role: 'party', ledgerId: L.party, amountPaise: 8_325_000 },
          { side: 'cr', role: 'sales', ledgerId: L.sales, amountPaise: 8_325_000 },
        ],
      } as never],
      proposals: [], flags: [],
      totals: { rowsScanned: 1, rowsDerived: 1, totalPaise: 8_325_000, currencies: ['USD'] },
      classification: { 2: { existence: 'new' } as never },
      counts: { new: 1, unchanged: 0, changed: 0, skipped: 0 },
    }
    const mapping = await prisma.bookkeepingImportMapping.create({
      data: { tallyCompanyId: companyId, sheetName: 'Sheet1', target: 'sales', columnMapJson: {}, currencyAliasesJson: {} },
    })
    const r = await h.run(() => commitBatch(companyId, {
      target: 'sales' as never, fileName: 'export.xlsx', fileSha256: uid('sha'), mappingId: mapping.id, mappingVersion: 1,
      partyDecisions: [], changedRowDecisions: [], batch,
    }, md.userId))
    expect(r.errors).toEqual([])
    expect(r.vouchersCreated).toBe(1)
    const v = await prisma.bookkeepingVoucher.findFirstOrThrow({ where: { tallyCompanyId: companyId, voucherNumber: number }, include: { entries: true } })
    expect(v.currency).toBe('USD')
    expect(v.exchangeRate?.toString()).toBe('83.25')
    const party = v.entries.find((e) => e.ledgerId === L.party)!
    expect(party.currency).toBe('USD')
    expect(Number(party.foreignAmountMinor)).toBe(100_000)
    expect(party.exchangeRate?.toString()).toBe('83.25')
    // The INR side posts as before.
    expect(Number(party.amountPaise)).toBe(8_325_000)
  })
})

describe('an imported row with cess and TCS, and a mapping that was used', () => {
  it('makes the ledgers it needs, keeps the row\'s own narration, and the mapping can be deleted and saved again', async () => {
    const number = uid('CES')
    const entry = (side: string, role: string, ledgerId: string | null, amountPaise: number) => ({ side, role, ledgerId, displayLabel: role, amountPaise })
    const batch = {
      vouchers: [{ rowNumber: 2, type: 'sales', date: '2025-08-16', invoiceOrBillNo: number, referenceNumber: 'PO-9', narration: 'October supply', placeOfSupply: null, reverseCharge: false, partyName: 'Acme', partyLedgerId: L.party,
        currency: 'INR', foreignAmountMinor: null, exchangeRate: null, totalPaise: 11_300, balanced: true, entries: [entry('dr', 'party', L.party, 11_300), entry('cr', 'sales', L.sales, 10_000), entry('cr', 'cess', null, 1_200), entry('cr', 'tcs', null, 100)] }],
      proposals: [], flags: [], totals: { rowsScanned: 1, rowsDerived: 1, totalPaise: 11_300, currencies: ['INR'] }, classification: { 2: { rowNumber: 2, existence: 'new' } }, counts: { new: 1, unchanged: 0, changed: 0, skipped: 0 },
    } as unknown as ClassifiedBatch
    const input = { sheetName: 'S', target: 'purchase_register' as const, headerRow: 1, columnMap: { A: 'date' as const, B: 'total' as const }, dateFormat: 'DD/MM/YYYY', currencyAliases: {} }
    const m = await h.run(() => saveMapping(prisma, companyId, input, md.userId))
    const r = await h.run(() => commitBatch(companyId, { target: 'sales_register', fileName: 'x.xlsx', fileSha256: uid('sha'), mappingId: m.id, mappingVersion: 1, partyDecisions: [], changedRowDecisions: [], batch }, md.userId))
    expect(r.errors).toEqual([])
    const v = await prisma.bookkeepingVoucher.findFirstOrThrow({ where: { tallyCompanyId: companyId, voucherNumber: number }, include: { entries: { include: { ledger: true } } } })
    expect([v.narration, v.referenceNumber]).toEqual(['October supply', 'PO-9'])
    expect(v.entries.map((e: { ledger: { name: string } }) => e.ledger.name)).toEqual(expect.arrayContaining(['Output Cess', 'TCS Payable']))
    await h.run(() => deleteMapping(prisma, companyId, m.id))
    expect(await h.run(() => getMapping(prisma, companyId, 'purchase_register'))).toBeNull()
    const again = await h.run(() => saveMapping(prisma, companyId, input, md.userId))
    expect([again.id, again.version]).toEqual([m.id, 2])
    expect(await h.run(() => getMapping(prisma, companyId, 'purchase_register'))).not.toBeNull()
  })
})
