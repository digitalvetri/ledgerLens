/**
 * Book converter: a customer's day book / bank book in their own layout → Ledgers + Vouchers files that import into
 * Books without errors and give the right balances.
 */
import { beforeAll, expect, it } from 'vitest'
import type { Session } from '../lib/auth'
import { BookkeepingCompanyService as Co } from '../services/BookkeepingCompanyService'
import { BookkeepingBootstrapService } from '../services/BookkeepingBootstrapService'
import { BookkeepingDataService as Data } from '../services/BookkeepingDataService'
import { ledgerBalances } from '../engine/balances'
import { convertBook } from '../../../ledger/server/book-converter'
import { parseCsv } from '../../ui-auditos/ui'
import { startHarness, type Harness } from './harness'

let h: Harness
beforeAll(async () => { h = await startHarness() })

async function importInto(name: string, ledgersCsv: string, vouchersCsv: string) {
  const s: Session = { ...h.owner.session, space: 'auditos' }
  return h.run(async () => {
    const co = await Co.create(s, { name, booksBeginFrom: '2026-04-01' })
    await BookkeepingBootstrapService.ensure(co.id)
    const led = parseCsv(ledgersCsv).rows
    expect((await Data.validateImport(s, co.id, 'ledgers', led)).invalid_rows).toBe(0)
    await Data.commitImport(s, co.id, 'ledgers', led)
    const vch = parseCsv(vouchersCsv).rows
    const pre = await Data.validateImport(s, co.id, 'vouchers', vch)
    expect(pre.issues.filter((i) => i.severity === 'error')).toEqual([])
    const done = await Data.commitImport(s, co.id, 'vouchers', vch)
    const bal = await ledgerBalances(co.id, {})
    return { done, of: (n: string) => bal.find((b) => b.ledgerName === n)?.closingPaise }
  })
}

it('a bank book (bank-statement style: Withdrawal / Deposit, no party column)', async () => {
  const csv = [
    'Txn Date,Narration,Withdrawal,Deposit,Balance',
    '01/11/2026,UPI/669063389865/A JERIL,50.00,,950.00',
    '02/11/2026,NEFT SALES RECEIPT RAVI,,"1,200.00","2,150.00"',
    '03/11/2026,Rent for November,500.00,,"1,650.00"',
  ].join('\n')
  const r = await convertBook(Buffer.from(csv), 'bank.csv', { account: 'HDFC Bank', kind: 'bank', debitMeans: 'out' })
  expect(r).toMatchObject({ lines: 3, vouchers: 3, moneyOutPaise: 55_000, moneyInPaise: 120_000, from: '2026-11-01', to: '2026-11-03' })
  expect(r.ledgersCsv).toContain('HDFC Bank,Bank Accounts')
  const { done, of } = await importInto('Bank book', r.ledgersCsv, r.vouchersCsv)
  expect(done).toMatchObject({ posted: 3, failed: 0 })
  expect(of('HDFC Bank')).toBe(65_000) // −50 + 1,200 − 500
  expect(of('Rent')).toBe(50_000) // "Rent for November" → the Rent ledger
  expect(of('Sales')).toBe(-120_000) // "SALES RECEIPT" → Sales
})

it('a cash book (accounting style: Dr = received) with party and ledger columns', async () => {
  const csv = [
    'Date,Party,Ledger,Particulars,Dr,Cr',
    '2026-11-05,Kumar Traders,,Cash received,"2,000.00",',
    '2026-11-06,,Electricity,TNEB bill,,800.00',
    '2026-11-07,Murugan,,Paid for repairs,,300.00',
  ].join('\n')
  const r = await convertBook(Buffer.from(csv), 'cash.csv', { account: 'Cash', kind: 'cash', debitMeans: 'in' })
  expect(r.columns).toMatchObject({ party: 'Party', head: 'Ledger' })
  expect(r).toMatchObject({ vouchers: 3, moneyInPaise: 200_000, moneyOutPaise: 110_000 })
  const { done, of } = await importInto('Cash book', r.ledgersCsv, r.vouchersCsv)
  expect(done).toMatchObject({ posted: 3, failed: 0 })
  expect(of('Cash')).toBe(90_000) // +2,000 − 800 − 300
  expect(of('Kumar Traders')).toBe(-200_000)
  expect(of('Electricity')).toBe(80_000)
  expect(of('Repairs & Maintenance')).toBe(30_000) // "Paid for repairs": the purpose is the expense; Murugan is named in the narration
})

it('says clearly when the file is not a book', async () => {
  await expect(convertBook(Buffer.from('Name,Phone\nRavi,98400'), 'x.csv', { account: 'Cash', kind: 'cash', debitMeans: 'in' }))
    .rejects.toThrow(/date and amount columns/)
})

it('takes the name out of bank-style narrations', async () => {
  const { partyFromNarration: p } = await import('../../../ledger/server/book-converter')
  expect(p('TO ONL UPI/DR/630639153171/A JERIL/SBIN/AJERIL@BPU/UP::00097')).toBe('A JERIL')
  expect(p('BY ONL 0000IMPSARL630520863785:V ARUMUGAM/IMPS TRANSA::00097')).toBe('V ARUMUGAM')
  expect(p('Kumar Traders')).toBe('Kumar Traders')
})
