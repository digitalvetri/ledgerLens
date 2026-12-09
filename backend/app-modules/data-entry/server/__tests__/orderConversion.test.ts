import { describe, expect, it } from 'vitest'
import { compareWithOrder, computeInvoice, orderBalance, orderLinesFromFacts, type InvoiceLineDraft, type OrderLine } from '../engine/orderConversion'

/** The order → invoice maths shared by the conversion screen and the server (engine/orderConversion.ts). */
const order: { lines: OrderLine[] } = {
  lines: [
    { description: 'Laptop', hsn: '8471', unit: 'Nos', qtyMilli: 3_000, ratePaise: 50_000_00, discountPaise: 0, gstRateBp: 1800, amountPaise: 150_000_00 },
    { description: 'Mouse', hsn: '8471', unit: 'Nos', qtyMilli: 10_000, ratePaise: 500_00, discountPaise: 0, gstRateBp: 1800, amountPaise: 5_000_00 },
  ],
}
const line = (o: Partial<InvoiceLineDraft>): InvoiceLineDraft => ({ orderLine: 0, description: 'Laptop', hsn: '', unit: 'Nos', qtyMilli: 1_000, ratePaise: 50_000_00, discountPaise: 0, gstRateBp: 1800, cessPaise: 0, ...o })

describe('computeInvoice', () => {
  it('recalculates lines, discount, charges, CGST/SGST within the state and the round-off', () => {
    const c = computeInvoice(
      [line({ qtyMilli: 2_000, ratePaise: 49_999_50, discountPaise: 1_000_00 }), line({ orderLine: null, description: 'Bag', qtyMilli: 1_000, ratePaise: 999_99, gstRateBp: 1200 })],
      [{ label: 'Freight', ledgerId: 'f', amountPaise: 500_00, gstRateBp: 1800 }],
      false,
    )
    expect(c.lines.map((l) => l.taxablePaise)).toEqual([98_999_00, 999_99]) // 2 × 49,999.50 − 1,000; 1 × 999.99
    expect(c.lines[0]).toMatchObject({ cgstPaise: 8_909_91, sgstPaise: 8_909_91, igstPaise: 0 })
    expect(c.charges[0]).toMatchObject({ cgstPaise: 45_00, sgstPaise: 45_00 })
    const t = c.totals
    expect(t.taxablePaise).toBe(98_999_00 + 999_99 + 500_00)
    expect(t.grossPaise).toBe(t.taxablePaise + t.cgstPaise + t.sgstPaise)
    expect(Math.abs(t.suggestedRoundOffPaise)).toBeLessThanOrEqual(50)
    expect(t.totalPaise % 100).toBe(0) // rounded to the rupee
  })

  it('IGST across states, a cess, and a round-off the person typed', () => {
    const c = computeInvoice([line({ cessPaise: 100_00 })], [], true, -7)
    expect(c.lines[0]).toMatchObject({ igstPaise: 9_000_00, cgstPaise: 0, sgstPaise: 0 })
    expect(c.totals).toMatchObject({ igstPaise: 9_000_00, cessPaise: 100_00, roundOffPaise: -7, totalPaise: 50_000_00 + 9_000_00 + 100_00 - 7 })
  })
})

describe('orderBalance', () => {
  it('pending → partial → converted; a cancelled invoice gives its quantity back; an altered one counts at its value now', () => {
    expect(orderBalance(order, []).status).toBe('pending')
    const first = { active: true, altered: false, currentTaxablePaise: 100_000_00, lines: [{ orderLine: 0, qtyMilli: 2_000, taxablePaise: 100_000_00 }] }
    const b1 = orderBalance(order, [first])
    expect(b1).toMatchObject({ status: 'partial', billedPaise: 100_000_00, remainingPaise: 55_000_00 })
    expect(b1.lines[0]).toMatchObject({ billedQtyMilli: 2_000, remainingQtyMilli: 1_000 })
    const second = { active: true, altered: false, currentTaxablePaise: 55_000_00, lines: [{ orderLine: 0, qtyMilli: 1_000, taxablePaise: 50_000_00 }, { orderLine: 1, qtyMilli: 10_000, taxablePaise: 5_000_00 }] }
    expect(orderBalance(order, [first, second]).status).toBe('converted')
    expect(orderBalance(order, [{ ...first, active: false }, second])).toMatchObject({ status: 'partial', remainingPaise: 100_000_00 })
    expect(orderBalance(order, [{ ...first, altered: true, currentTaxablePaise: 90_000_00 }]).billedPaise).toBe(90_000_00)
  })
})

describe('compareWithOrder', () => {
  it('shows billed vs ordered, rate changes, added and not-billed lines, and flags billing beyond what is left', () => {
    const bal = orderBalance(order, [])
    const inv = computeInvoice([line({ qtyMilli: 2_000, ratePaise: 48_000_00 }), line({ orderLine: null, description: 'Bag', ratePaise: 1_000_00, gstRateBp: 0 })], [], false)
    const c = compareWithOrder(order, bal, inv, false)
    expect(c.rows.map((r) => [r.kind, r.description, r.billedQtyMilli, r.remainingAfterQtyMilli])).toEqual([
      ['from_order', 'Laptop', 2_000, 1_000], ['added', 'Bag', 1_000, null], ['not_billed', 'Mouse', 0, 10_000],
    ])
    expect(c.rows[0]).toMatchObject({ orderRatePaise: 50_000_00, invoiceRatePaise: 48_000_00 })
    expect(c).toMatchObject({ exceedsQuantity: false, exceedsValue: false, remainingBeforePaise: 155_000_00, remainingAfterPaise: 59_000_00 })
    const over = compareWithOrder(order, bal, computeInvoice([line({ qtyMilli: 4_000 })], [], false), false)
    expect(over.exceedsQuantity).toBe(true)
    expect(over.rows[0]!.exceeds).toBe(true)
  })
})

describe('orderLinesFromFacts', () => {
  it('reads the printed lines; a missing rate is the amount for one unit', () => {
    const lines = orderLinesFromFacts({ lines: [
      { description: 'Label printer', hsn: '8443', qty: '5', unit: 'Nos', rate: '12,000.00', discount: '', gst_rate: '18', amount: '60,000.00' },
      { description: 'Installation', hsn: '', qty: '', unit: '', rate: '', discount: '', gst_rate: '18', amount: '2,000' },
    ] })
    expect(lines[0]).toMatchObject({ qtyMilli: 5_000, ratePaise: 12_000_00, gstRateBp: 1800, amountPaise: 60_000_00 })
    expect(lines[1]).toMatchObject({ qtyMilli: 1_000, ratePaise: 2_000_00, amountPaise: 2_000_00 })
  })
})
