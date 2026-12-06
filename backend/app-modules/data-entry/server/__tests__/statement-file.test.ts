import { beforeAll, describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { makeStatementPdf } from '@ledgerlens/core/statement-pdf-make'
import { startHarness, uid, type ApiResult, type Harness, type Member } from './harness'
import { readStatementFile } from '../routes.statementFile'

/**
 * Bank statement upload + automatic matching (routes.statementFile.ts, a LedgerLens addition).
 *  - the bank's own file is read: a bank-layout CSV (title rows, "Withdrawal Amt.", dd/mm/yy), Excel, a net-banking
 *    PDF, a password-protected PDF; a file that is not a statement is refused with a reason;
 *  - the matcher links a line to a voucher only when there is no doubt (same UTR/reference, or the one voucher with
 *    that amount within 7 days that no other line wants), never gives one voucher to two lines, never posts.
 */
let h: Harness
let viewer: Member
let companyId = ''
const L: Record<string, string> = {}
const C = () => `/api/data-entry/companies/${companyId}`

async function api(path: string, opts: { method?: string; body?: unknown; as?: Member } = {}): Promise<ApiResult> {
  const r = await h.api(path, opts)
  return { status: r.status, body: r.body && typeof r.body === 'object' && 'data' in r.body ? r.body.data : r.body }
}
async function ledger(name: string, groupName: string) {
  const g = await h.prisma.bookkeepingGroup.findFirstOrThrow({ where: { tallyCompanyId: companyId, name: groupName } })
  const r = await api(`${C()}/ledgers`, { method: 'POST', body: { name, group_id: g.id } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.id as string
}
/** Money out of the bank (payment) or into it (receipt). */
async function voucher(date: string, paise: number, other: string, dir: 'out' | 'in', ref?: string) {
  const out = dir === 'out'
  const r = await api(`${C()}/vouchers`, { method: 'POST', body: {
    voucher_type_code: out ? 'payment' : 'receipt', date, reference_number: ref ?? null,
    entries: [
      { ledger_id: out ? other : L.bank, entry_type: 'dr', amount_paise: paise },
      { ledger_id: out ? L.bank : other, entry_type: 'cr', amount_paise: paise },
    ] } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body as { id: string; voucher_number: string }
}
const lines = async () => (await api(`${C()}/banking/accounts/${L.bank}/statement-lines?status=all`)).body.items as { id: string; description: string; status: string }[]
const statusOf = async (desc: string) => (await lines()).find((l) => l.description === desc)!.status

beforeAll(async () => {
  h = await startHarness()
  viewer = await h.member('viewer')
  const client = await h.client(uid('Lens'))
  const co = await api('/api/data-entry/companies', { method: 'POST', body: { name: uid('Books'), state: 'Tamil Nadu', books_begin_from: '2026-04-01', client_id: client.id } })
  expect(co.status, JSON.stringify(co.body)).toBe(201)
  companyId = co.body.id
  L.bank = await ledger('HDFC Bank Current A/c', 'Bank Accounts')
  L.rent = await ledger('Shop Rent', 'Indirect Expenses')
  L.customer = await ledger('Sri Balaji Traders', 'Sundry Debtors')
  L.supplier = await ledger('Velan Suppliers', 'Sundry Creditors')
})

describe('reading the bank\'s own file', () => {
  it('a bank-layout CSV: title rows skipped, columns found, dd/mm/yy dates, totals row ignored, balance checked', async () => {
    const csv = [
      'HDFC BANK Ltd.,,,,,,', 'Statement of account,,,,,,', ',,,,,,',
      'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
      '03/11/26,NEFT-SHOP RENT NOV,N307261234,03/11/26,"12,000.00",,"5,40,000.00"',
      '05/11/26,UPI-SRI BALAJI TRADERS-442084320777,442084320777,05/11/26,,"1,00,000.00","6,40,000.00"',
      ',,,,,,', 'Total,,,,"12,000.00","1,00,000.00",',
    ].join('\n')
    const r = await h.run(() => readStatementFile(Buffer.from(csv), 'Acct_Statement.csv', null))
    expect(r).toMatchObject({ kind: 'csv', method: 'columns', from: '2026-11-03', to: '2026-11-05', balance_check: 'ok', closing_paise: 64_000_000 })
    expect(r.lines).toEqual([
      { date: '2026-11-03', description: 'NEFT-SHOP RENT NOV', ref_number: 'N307261234', debit_paise: 1_200_000, credit_paise: 0, balance_paise: 54_000_000 },
      { date: '2026-11-05', description: 'UPI-SRI BALAJI TRADERS-442084320777', ref_number: '442084320777', debit_paise: 0, credit_paise: 10_000_000, balance_paise: 64_000_000 },
    ])
  })

  it('an Excel file with its own column names', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Statement')
    ws.addRow(['State Bank of India']); ws.addRow([])
    ws.addRow(['Txn Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance'])
    ws.addRow(['02/11/2026', 'BY TRANSFER-NEFT KAVERI', 'SBIN226307', '', 25000, 577000])
    ws.addRow(['04/11/2026', 'TO TRANSFER-UPI LAKSHMI', '', 13000, '', 564000])
    const buf = Buffer.from(await wb.xlsx.writeBuffer())
    const r = await h.run(() => readStatementFile(buf, 'sbi.xlsx', null))
    expect(r.kind).toBe('xlsx')
    expect(r.lines.map((l) => [l.date, l.debit_paise, l.credit_paise])).toEqual([['2026-11-02', 0, 2_500_000], ['2026-11-04', 1_300_000, 0]])
    expect(r.balance_check).toBe('ok')
  })

  it('a net-banking PDF, and a password-protected one (asks, then opens)', async () => {
    const d = (day: number) => new Date(Date.UTC(2026, 10, day) - 330 * 60_000)
    const spec = { bank: 'hdfc' as const, accountNo: '50100012344521', holder: 'LENS', opening: 5_52_000_00, lines: [
      { date: d(2), narration: 'ATW-CASH WDL', debit: 2_000_00 },
      { date: d(5), narration: 'UPI-SRI BALAJI TRADERS-442084320777', credit: 1_00_000_00 },
    ] }
    const r = await h.run(async () => readStatementFile(await makeStatementPdf(spec), 'hdfc.pdf', null))
    expect(r).toMatchObject({ kind: 'pdf', method: 'pdf', bank: 'HDFC Bank', account_last4: '4521', balance_check: 'ok', closing_paise: 6_50_000_00 })
    expect(r.lines).toHaveLength(2)
    const locked = await makeStatementPdf({ ...spec, password: 'lens1234' })
    await expect(h.run(() => readStatementFile(locked, 'hdfc.pdf', null))).rejects.toMatchObject({ code: 'needs_password' })
    await expect(h.run(() => readStatementFile(locked, 'hdfc.pdf', 'wrong'))).rejects.toMatchObject({ code: 'wrong_password' })
    expect((await h.run(() => readStatementFile(locked, 'hdfc.pdf', 'lens1234'))).lines).toHaveLength(2)
  })

  it('a file that is not a statement is refused with a reason', async () => {
    await expect(h.run(() => readStatementFile(Buffer.from('name,age\nRavi,30\n'), 'people.csv', null))).rejects.toMatchObject({ code: 'columns_not_found' })
    await expect(h.run(() => readStatementFile(Buffer.from('x'), 'old.xls', null))).rejects.toMatchObject({ code: 'old_excel' })
  })
})

describe('automatic matching', () => {
  const V: Record<string, { id: string }> = {}

  beforeAll(async () => {
    V.utr = await voucher('2026-11-05', 10_000_000, L.customer, 'in', '442084320777') // receipt with the UTR
    V.rent = await voucher('2026-11-03', 1_200_000, L.rent, 'out')                    // the only ₹12,000 payment
    V.a = await voucher('2026-11-10', 500_000, L.supplier, 'out')                      // two ₹5,000 payments close together
    V.b = await voucher('2026-11-12', 500_000, L.supplier, 'out')
    V.c = await voucher('2026-11-20', 300_000, L.supplier, 'out')                      // one ₹3,000 payment …
    V.far = await voucher('2026-10-01', 70_000, L.rent, 'out')                         // ₹700, far from the bank date
    V.cancelled = await voucher('2026-11-25', 90_000, L.rent, 'out')
    expect((await api(`${C()}/vouchers/${V.cancelled.id}/cancel`, { method: 'POST', body: { reason: 'test' } })).status).toBe(200)
    const rows = [
      { date: '2026-11-07', description: 'UPI-SRI BALAJI TRADERS-442084320777', credit_paise: 10_000_000 }, // ref, 2 days late
      { date: '2026-11-04', description: 'NEFT-SHOP RENT NOV', debit_paise: 1_200_000 },
      { date: '2026-11-11', description: 'NEFT VELAN 5000', debit_paise: 500_000 },                       // 2 candidates
      { date: '2026-11-21', description: 'IMPS VELAN 3000 A', debit_paise: 300_000 },                     // … wanted by two lines
      { date: '2026-11-22', description: 'IMPS VELAN 3000 B', debit_paise: 300_000 },
      { date: '2026-11-20', description: 'CASH DEP', credit_paise: 300_000 },                             // wrong direction
      { date: '2026-11-28', description: 'RENT 700', debit_paise: 70_000 },                               // too far
      { date: '2026-11-26', description: 'CANCELLED ONE', debit_paise: 90_000 },                          // voucher cancelled
      { date: '2026-11-29', description: 'SMS ALERT CHARGES', debit_paise: 1_770 },                       // not in the books
    ]
    const imp = await api(`${C()}/banking/accounts/${L.bank}/statement`, { method: 'POST', body: { rows } })
    expect(imp.status, JSON.stringify(imp.body)).toBe(201)
  })

  it('a Viewer cannot run it', async () => {
    expect((await api(`${C()}/banking/accounts/${L.bank}/statement/auto-match`, { method: 'POST', body: {}, as: viewer })).status).toBe(403)
  })

  it('matches only where there is no doubt, and says what is left', async () => {
    const r = await api(`${C()}/banking/accounts/${L.bank}/statement/auto-match`, { method: 'POST', body: {} })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toEqual({ matched: 2, matched_by_reference: 1, matched_by_amount: 1, needs_choice: 3, not_in_books: 4, still_unmatched: 7 })
    expect(await statusOf('UPI-SRI BALAJI TRADERS-442084320777')).toBe('matched')
    expect(await statusOf('NEFT-SHOP RENT NOV')).toBe('matched')
    for (const d of ['NEFT VELAN 5000', 'IMPS VELAN 3000 A', 'IMPS VELAN 3000 B', 'CASH DEP', 'RENT 700', 'CANCELLED ONE', 'SMS ALERT CHARGES']) {
      expect(await statusOf(d), d).toBe('unmatched')
    }
    // The books see it: the reconciliation lists the two as matched.
    const rec = await api(`${C()}/banking/accounts/${L.bank}/reconciliation?statement_date=2026-11-30`)
    expect(rec.status, JSON.stringify(rec.body)).toBe(200)
    expect(rec.body.matched_count).toBe(2)
  })

  it('running it again changes nothing; a person\'s choice then unlocks the next line', async () => {
    const again = await api(`${C()}/banking/accounts/${L.bank}/statement/auto-match`, { method: 'POST', body: {} })
    expect(again.body.matched).toBe(0)
    // The person matches "3000 A" by hand; "3000 B" then has no voucher left.
    const a = (await lines()).find((l) => l.description === 'IMPS VELAN 3000 A')!
    const sug = await api(`${C()}/banking/statement-lines/${a.id}/suggestions`)
    expect(sug.body.items).toHaveLength(1)
    expect((await api(`${C()}/banking/statement-lines/${a.id}/match`, { method: 'POST', body: { entry_id: sug.body.items[0].entry_id } })).status).toBe(200)
    const after = await api(`${C()}/banking/accounts/${L.bank}/statement/auto-match`, { method: 'POST', body: {} })
    expect(after.body).toMatchObject({ matched: 0, needs_choice: 1 })
    // Unmatch still works on an automatic match.
    const utr = (await lines()).find((l) => l.description.startsWith('UPI-SRI BALAJI'))!
    expect((await api(`${C()}/banking/statement-lines/${utr.id}/unmatch`, { method: 'POST', body: {} })).status).toBe(200)
    expect(await statusOf(utr.description)).toBe('unmatched')
  })

  it('never posts a voucher', async () => {
    const vs = await api(`${C()}/vouchers?from=2026-04-01&to=2027-03-31&limit=500`)
    expect(vs.body.items).toHaveLength(7)
  })
})

describe('why a line is unmatched', () => {
  it('each unmatched line has a reason: the bank charge, and the rest missing proof', async () => {
    const r = await api(`${C()}/banking/accounts/${L.bank}/statement/line-reasons`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const all = await lines()
    const desc = (id: string) => all.find((l) => l.id === id)!.description
    const by = Object.fromEntries((r.body.items as { line_id: string; reason: string }[]).map((i) => [desc(i.line_id), i.reason]))
    expect(by['SMS ALERT CHARGES']).toBe('bank_charge')
    expect(by['NEFT VELAN 5000']).toBe('missing_proof')
    expect(Object.keys(by)).not.toContain('NEFT-SHOP RENT NOV') // matched lines have no reason
    expect((await api(`${C()}/banking/accounts/${L.bank}/statement/line-reasons`, { as: viewer })).status).toBe(200)
  })
})

describe('sideMismatches', () => {
  it('counts DR / CR descriptions whose amount sits in the other column', async () => {
    const { sideMismatches } = await import('../routes.statementFile')
    const ok = [
      { narration: 'TO ONL UPI/DR/1/JIO', debitPaise: 5000, creditPaise: 0 },
      { narration: 'BY ONL UPI/CR/2/SAMITHA', debitPaise: 0, creditPaise: 200000 },
      { narration: 'NEFT SALARY', debitPaise: 0, creditPaise: 100 },
    ]
    expect(sideMismatches(ok)).toBe(0)
    expect(sideMismatches([...ok, { narration: 'TO ONL UPI/DR/3/A JERIL', debitPaise: 0, creditPaise: 5000 }])).toBe(1)
  })
})
