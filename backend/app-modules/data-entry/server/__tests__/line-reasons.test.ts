import { describe, expect, it } from 'vitest'
import { isBankCharge, reasonFor } from '../lineReasons'
import type { CaptureItem } from '../routes.captures'

/** Why an unmatched bank line is unmatched (lineReasons.ts): bank charge / screenshot waiting / missing proof. */
const line = (description: string, debit: number, credit = 0, date = '2026-12-03', ref: string | null = null) =>
  ({ id: 'l', date, description, ref_number: ref, debit_paise: debit, credit_paise: credit })
const shot = (p: Partial<CaptureItem>) => ({ id: 'c1', utr: null, amount_paise: 0, direction: 'outflow', date: '2026-12-01', counterparty: 'X', ...p }) as CaptureItem

describe('line reasons', () => {
  it('the bank\'s own charges and interest are bank charges; real payments are not', () => {
    for (const d of ['SMS ALERT CHARGES', 'ACCOUNT MAINTENANCE CHARGES INCL GST', 'ATM ANNUAL FEE', 'MIN BAL CHGS', 'INT.PD 30-09-2026', 'CGST ON CHGS', 'INTEREST CREDIT'])
      expect(isBankCharge(d), d).toBe(true)
    for (const d of ['NEFT DR-SHOP RENT DEC 2026', 'UPI-SIVA DISTRIBUTORS-SIVADISTRIBUTORS@OKICICI', 'IMPS-UNKNOWN PAYEE', 'SALARY TRANSFER-SEP 2026'])
      expect(isBankCharge(d), d).toBe(false)
  })

  it('a waiting screenshot with the UTR on the line, or the one with the same amount and direction within 3 days', () => {
    const w = [shot({ id: 'siva', utr: '633501180001', amount_paise: 1_888_000, counterparty: 'Siva Distributors' }), shot({ id: 'mani', amount_paise: 1_250_000, direction: 'inflow', date: '2026-12-02', counterparty: 'Mani Enterprises' })]
    expect(reasonFor(line('UPI-SIVA DISTRIBUTORS', 1_888_000, 0, '2026-12-01', '633501180001'), w)).toEqual({ reason: 'screenshot_waiting', capture: { id: 'siva', counterparty: 'Siva Distributors' } })
    expect(reasonFor(line('NEFT CR', 0, 1_250_000, '2026-12-04'), w).capture?.id).toBe('mani')
    expect(reasonFor(line('NEFT CR', 0, 1_250_000, '2026-12-09'), w).reason).toBe('missing_proof') // 7 days apart
    expect(reasonFor(line('NEFT DR', 1_250_000, 0, '2026-12-02'), w).reason).toBe('missing_proof') // money out, the screenshot is money in
    // Two screenshots with that amount: no guess.
    const two = [shot({ id: 'a', amount_paise: 500_000 }), shot({ id: 'b', amount_paise: 500_000, date: '2026-12-02' })]
    expect(reasonFor(line('IMPS', 500_000, 0, '2026-12-01'), two).reason).toBe('missing_proof')
  })

  it('anything else is missing proof', () => {
    expect(reasonFor(line('NEFT DR-SHOP RENT DEC 2026', 1_200_000), [])).toEqual({ reason: 'missing_proof', capture: null })
  })
})
