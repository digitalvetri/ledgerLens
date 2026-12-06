/**
 * The Ledger page's "Ledgers file" + "Export vouchers" CSVs import cleanly into a Books company:
 * every row valid, every voucher posted, and the bank ledger ends with the right balance.
 */
import { beforeAll, expect, it } from 'vitest'
import type { BookEntry } from '@ledgerlens/core/books-model'
import type { Session } from '../lib/auth'
import { BookkeepingCompanyService as Co } from '../services/BookkeepingCompanyService'
import { BookkeepingBootstrapService } from '../services/BookkeepingBootstrapService'
import { BookkeepingDataService as Data } from '../services/BookkeepingDataService'
import { ledgerBalances } from '../engine/balances'
import { prisma } from '../lib/prisma'
import { buildAuditosFiles, UNKNOWN_PARTY } from '../../../ledger/ui/auditos-export'
import { parseCsv } from '../../ui-auditos/ui'
import { BookkeepingBankingService as Bank } from '../services/BookkeepingBankingService'
import { autoMatch } from '../routes.statementFile'
import { startHarness, type Harness } from './harness'

let h: Harness
beforeAll(async () => { h = await startHarness() })

const entry = (o: Partial<BookEntry> & Pick<BookEntry, 'id' | 'txnAt' | 'amountPaise' | 'direction'>): BookEntry => ({
  shortId: o.id, partyName: null, narration: null, accountId: 'bank1', bookAccountId: 'bank1', isCash: false, tally: 'unchecked',
  source: 'screenshot', groupId: null, utr: null, transferId: null, proofs: [], ...o,
} as BookEntry)

it('exported ledgers and vouchers import into Books', async () => {
  const entries: BookEntry[] = [
    entry({ id: 'A1', txnAt: '2026-11-20T08:04:00Z', amountPaise: 5000, direction: 'out', partyName: 'A Jeril', utr: '669063389865' }),
    entry({ id: 'A2', txnAt: '2026-11-21T07:55:00Z', amountPaise: 6000, direction: 'out', partyName: 'SAMITHA K', narration: 'tea, snacks' }),
    entry({ id: 'A3', txnAt: '2026-11-22T07:55:00Z', amountPaise: 1_200_000, direction: 'in', partyName: 'Ravi "R" Kumar' }),
    entry({ id: 'A4', txnAt: '2026-11-23T07:55:00Z', amountPaise: 2000, direction: 'out' }), // no name on the screenshot
    // Captioned on WhatsApp: the caption names the ledger.
    entry({ id: 'C1', txnAt: '2026-11-25T05:00:00Z', amountPaise: 1_500_000, direction: 'out', partyName: 'SAMITHA K', caption: 'Nov rent' }),
    entry({ id: 'C2', txnAt: '2026-11-26T05:00:00Z', amountPaise: 300_000, direction: 'in', partyName: 'Walk-in', caption: 'sale' }),
    // A bank → cash transfer: both legs listed, one Contra.
    entry({ id: 'T1', txnAt: '2026-11-24T05:00:00Z', amountPaise: 100_000, direction: 'out', transferId: 'x' }),
    entry({ id: 'T2', txnAt: '2026-11-24T05:00:00Z', amountPaise: 100_000, direction: 'in', transferId: 'x', accountId: null, bookAccountId: 'cash', isCash: true }),
  ]
  const files = buildAuditosFiles(entries, (id) => (id === 'bank1' ? 'City Union Bank XX1234' : id === 'cash' ? 'Cash' : null))
  expect(files.voucherCount).toBe(7)
  expect(files.vouchers.split('\n')[0]).toBe('voucher_key,voucher_type,date,voucher_number,ledger,dr_cr,amount,narration,reference')

  const s: Session = { ...h.owner.session, space: 'auditos' }
  await h.run(async () => {
    const co = await Co.create(s, { name: 'Export Roundtrip', booksBeginFrom: '2026-04-01' })
    await BookkeepingBootstrapService.ensure(co.id)

    const led = parseCsv(files.ledgers).rows
    expect((await Data.validateImport(s, co.id, 'ledgers', led)).invalid_rows).toBe(0)
    await Data.commitImport(s, co.id, 'ledgers', led)

    const vch = parseCsv(files.vouchers).rows
    const pre = await Data.validateImport(s, co.id, 'vouchers', vch)
    expect(pre.issues.filter((i) => i.severity === 'error')).toEqual([])
    const done = await Data.commitImport(s, co.id, 'vouchers', vch)
    expect(done).toMatchObject({ posted: 7, failed: 0 })
    // The same file again (or a later export still holding these entries): nothing is posted twice.
    expect((await Data.validateImport(s, co.id, 'vouchers', vch)).duplicate_rows).toBe(vch.length)
    expect(await Data.commitImport(s, co.id, 'vouchers', vch)).toMatchObject({ posted: 0, skipped_existing: 7, failed: 0 })
    // An older file without the reference column, with a caption added since: still recognised by the UTR.
    const old = vch.map((r) => ({ ...r, reference: '', narration: `${String(r.narration)} · tea` }))
    expect(await Data.commitImport(s, co.id, 'vouchers', old.filter((r) => /\d{12}/.test(String(r.narration))))).toMatchObject({ posted: 0, failed: 0 })
    // Payments are expenses (no party ledger); only the receipt shows its party. The Contra has none.
    const vs = await prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: co.id }, select: { partyLedgerId: true, narration: true } })
    const ledgerName = new Map((await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co.id }, select: { id: true, name: true } })).map((l) => [l.id, l.name]))
    expect(vs.map((v) => (v.partyLedgerId ? ledgerName.get(v.partyLedgerId) : null)).sort()).toEqual(['Ravi "R" Kumar', null, null, null, null, null, null].sort())

    // Bank: +12,000 − 50 − 60 − 20 − 1,000 − 15,000 (rent) + 3,000 (sale) = −1,130. Cash: 1,000 Dr. Sundry Expenses holds the ₹50 + ₹60 + nameless ₹20.
    const bal = await ledgerBalances(co.id, {})
    const of = (n: string) => bal.find((b) => b.ledgerName === n)?.closingPaise
    expect(of('City Union Bank XX1234')).toBe(-113_000)
    expect(of('Rent')).toBe(1_500_000)
    expect(of('Sales')).toBe(-300_000)
    expect(of('SAMITHA K')).toBeUndefined() // a payment to a person is an expense, never a supplier ledger
    expect(of('Sundry Expenses')).toBe(13_000)
    expect(files.vouchers).toContain('Nov rent · paid to SAMITHA K')

    // The month's bank statement, any bank: the vouchers are found on it by UTR, else by the only same-amount voucher.
    const bank = (await prisma.bookkeepingLedger.findFirst({ where: { tallyCompanyId: co.id, name: 'City Union Bank XX1234' }, select: { id: true } }))!.id
    await Bank.importStatement(s, co.id, bank, [
      { date: '2026-11-20', description: 'TO ONL UPI/DR/999999999999/M S K G/ICIC', debitPaise: 5000 }, // same day, same ₹50: a look-alike
      { date: '2026-11-20', description: 'TO ONL UPI/DR/669063389865/A JERIL/SBIN', debitPaise: 5000 },
      { date: '2026-11-21', description: 'TO ONL UPI/DR/632509998098/SAMITHAK/SBIN', debitPaise: 6000 },
      { date: '2026-11-22', description: 'BY ONL NEFT RAVI KUMAR', creditPaise: 1_200_000 },
      { date: '2026-11-23', description: 'TO ONL UPI/DR/111122223333/SWIGGY', debitPaise: 17000 }, // never sent on WhatsApp
    ])
    const m = await autoMatch(s, co.id, bank)
    expect(m).toMatchObject({ matched: 3, matched_by_reference: 1, not_in_books: 2 })
    const lines = await Bank.listStatementLines(s, co.id, bank)
    const show = (d: string) => { const l = lines.find((x) => x.description.includes(d))!; return l.status === 'matched' ? (l.matched_party_name ?? 'matched') : 'not in books' }
    expect(show('A JERIL')).toBe('matched') // an expense (no party), found by its UTR though a look-alike ₹50 is on the same day
    expect(show('M S K G')).toBe('not in books') // the look-alike is left alone
    expect(show('RAVI KUMAR')).toBe('Ravi "R" Kumar') // only ₹12,000 voucher within 7 days
    expect(show('SWIGGY')).toBe('not in books')
    expect(of('Cash')).toBe(100_000)
    expect(of(UNKNOWN_PARTY)).toBeUndefined()
    expect(of('Sundry Expenses')).toBe(13_000)
    expect(of('Ravi "R" Kumar')).toBe(-1_200_000)
  })
})
