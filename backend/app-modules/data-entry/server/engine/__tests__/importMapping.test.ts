import { describe, expect, it } from 'vitest'
import { autoMapColumns } from '../../../ui-auditos/lib/importMapping'
import { MAPPABLE_FIELDS as SCREEN_FIELDS } from '../../../ui-auditos/lib/bookkeeping'
import { MAPPABLE_FIELDS } from '../../services/BookkeepingImportService'
import { deriveBatch, type LedgerSnapshot } from '../deriveVouchers'

const cols = (h: string[]) => h.map((_, i) => String.fromCharCode(65 + i))
const map = (h: string[], t: 'sales_register' | 'purchase_register' | 'receipt_register' | 'payment_register' = 'sales_register') => autoMapColumns(cols(h), h, t)
const HEAD = ['DATE', 'INVOICE NO', 'Done by', 'NAME', 'PROJECT NAME', 'Stage', 'Currency Vaue', 'Currency Vaue', 'TAXABLE VALUE', 'EXPORT', 'Charges', 'IGST', 'CGST', 'SGST', 'TOTAL']
const bank = { ledgerId: 'B', name: 'HDFC Bank' }
const ledgers: LedgerSnapshot = {
  parties: [], salesLedgers: [{ ledgerId: 'S', name: 'Sales' }], purchaseLedgers: [], bankLedgers: [bank], cashLedgers: [], salesLedgerId: 'S', purchaseLedgerId: 'P',
  cgstOutputLedgerId: 'co', sgstOutputLedgerId: 'so', igstOutputLedgerId: 'io', cessOutputLedgerId: 'xo', cgstInputLedgerId: 'ci', sgstInputLedgerId: 'si', igstInputLedgerId: 'ii', cessInputLedgerId: 'xi',
  tdsLedgerId: 'tds', tcsLedgerId: 'tcs', discountLedgerId: 'd', roundOffLedgerId: 'r', freightLedgerId: 'f',
}
const run = (h: string[], rows: string[][], target: 'sales_register' | 'receipt_register' | 'payment_register' = 'sales_register') => deriveBatch(rows, { target, columnMap: map(h, target), headerRow: 1, dateFormat: 'DD/MM/YYYY', currencyAliases: {}, ledgers })

describe('Excel import: columns mapped from their headings', () => {
  it('a sales register with columns of the client\'s own: those stay on Ignore', () => expect(map(HEAD)).toEqual({ A: 'date', B: 'invoice_no', D: 'customer', E: 'description', G: 'currency', I: 'taxable_value', L: 'igst', M: 'cgst', N: 'sgst', O: 'total' }))
  it('NAME is the supplier on a purchase register', () => expect(map(['Date', 'Bill No', 'Name', 'Total'], 'purchase_register')).toEqual({ A: 'date', B: 'bill_no', C: 'supplier', D: 'total' }))
  it('the extra columns', () => expect(Object.values(map(['Narration', 'Discount', 'Freight', 'Round Off', 'TDS', 'TCS', 'HSN', 'Qty', 'Rate']))).toEqual(['narration', 'discount', 'freight', 'round_off', 'tds', 'tcs', 'hsn', 'quantity', 'rate']))
  it('the screen and the server know the same fields', () => expect([...SCREEN_FIELDS]).toEqual([...MAPPABLE_FIELDS]))
})

describe('Excel import: preview', () => {
  const row = (o: { exp?: string; tot?: string; name?: string }) => ['05/10/2026', 'A/1', '', o.name ?? 'Cedar Inc', 'Trial', '', '$', '100', '', o.exp ?? '', '', '', '', '', o.tot ?? '']
  it('a row with no Total is flagged, not guessed from another column', () => {
    const b = run(HEAD, [row({ exp: '5000' }), row({ tot: '47217.88792' }), row({ tot: '10', name: '' })])
    expect(b.vouchers.map((v) => [v.totalPaise, v.partyName, v.currency, v.balanced])).toEqual([[4721789, 'Cedar Inc', '$', true], [1000, '', '$', true]])
    expect(b.flags.map((f) => f.kind)).toEqual(['missing_amount', 'missing_party'])
  })
  it('freight, round off and TCS balance', () => expect(run(['Date', 'Invoice No', 'Customer', 'Taxable Value', 'CGST', 'SGST', 'Freight', 'Round Off', 'TCS', 'Total'], [['05/10/2026', '1', 'Palm', '1000', '90', '90', '50', '-0.50', '10', '1239.50']]).vouchers[0]!.balanced).toBe(true))
  it('receipt and payment registers give vouchers on the bank', () => {
    const h = ['Date', 'Voucher No', 'Name', 'Amount']
    expect(run(h, [['05/10/2026', 'R1', 'Palm', '500']], 'receipt_register').vouchers[0]!.entries.map((e) => [e.side, e.role])).toEqual([['dr', 'bank'], ['cr', 'party']])
    expect(run(h, [['05/10/2026', 'P1', 'Neem', '500']], 'payment_register').vouchers[0]!.entries.map((e) => [e.side, e.role])).toEqual([['dr', 'party'], ['cr', 'bank']])
  })
})
