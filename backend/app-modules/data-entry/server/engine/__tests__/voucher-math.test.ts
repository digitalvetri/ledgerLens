import { describe, expect, it } from 'vitest'
import { NOTE_SIDES, flowOf, isInterState, splitTax, taxableFromInclusive } from '../voucherMath'

describe('inter-state = supplier state vs place of supply', () => {
  const TN = '33', KA = '29'
  it('sale by a TN company to a KA buyer is inter-state (the old rule compared the buyer with itself)', () => {
    expect(isInterState({ flow: flowOf('sales')!, companyState: TN, partyState: KA, placeOfSupply: KA })).toBe(true)
    expect(isInterState({ flow: 'outward', companyState: TN, partyState: KA })).toBe(true) // POS defaults to the buyer
    expect(isInterState({ flow: 'outward', companyState: TN, partyState: TN, placeOfSupply: '33' })).toBe(false)
  })
  it('purchase from a KA supplier into TN is inter-state; unknown states are not guessed', () => {
    expect(isInterState({ flow: flowOf('purchase')!, companyState: TN, partyState: KA })).toBe(true)
    expect(isInterState({ flow: 'inward', companyState: TN, partyState: TN })).toBe(false)
    expect(isInterState({ flow: 'outward', companyState: null, partyState: KA })).toBeNull()
  })
})

describe('GST arithmetic', () => {
  it('CGST and SGST are each half the rate, rounded on their own', () => {
    expect(splitTax(10_001, 1800, false)).toEqual({ cgst_paise: 900, sgst_paise: 900, igst_paise: 0 })
    expect(splitTax(10_001, 1800, true)).toEqual({ cgst_paise: 0, sgst_paise: 0, igst_paise: 1800 })
  })
  it('tax-inclusive ₹1,180 at 18% → taxable ₹1,000', () => {
    expect(taxableFromInclusive(118_000, 1800)).toBe(100_000)
  })
})

describe('note directions', () => {
  it('credit note reverses a sale, debit note reverses a purchase', () => {
    expect(NOTE_SIDES.sales).toMatchObject({ party: 'dr', trade: 'cr', tax: 'cr' })
    expect(NOTE_SIDES.credit_note).toMatchObject({ party: 'cr', trade: 'dr', tax: 'dr', tradeGroup: 'Sales Accounts', gstDirection: 'output' })
    expect(NOTE_SIDES.purchase).toMatchObject({ party: 'cr', trade: 'dr', tax: 'dr' })
    expect(NOTE_SIDES.debit_note).toMatchObject({ party: 'dr', trade: 'cr', tax: 'cr', tradeGroup: 'Purchase Accounts', gstDirection: 'input' })
  })
})

describe('GST set-off (ss. 49 / 49A, rule 88A)', () => {
  it('IGST credit first: IGST, then CGST, then SGST; CGST never pays SGST', async () => {
    const { gstSetOff } = await import('../gst')
    const r = gstSetOff({ igst: 1000, cgst: 500, sgst: 500, cess: 0 }, { igst: 1200, cgst: 0, sgst: 300, cess: 0 })
    expect(r.payable).toEqual({ igst: 0, cgst: 300, sgst: 200, cess: 0 })
    const k = gstSetOff({ igst: 0, cgst: 100, sgst: 400, cess: 0 }, { igst: 0, cgst: 400, sgst: 0, cess: 0 })
    expect(k.payable).toEqual({ igst: 0, cgst: 0, sgst: 400, cess: 0 })
    expect(k.carried.cgst).toBe(300)
  })
})
