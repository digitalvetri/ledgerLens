import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { clientDocuments, eq, withFirm } from '@ledgerlens/db'
import { startHarness, uid, type Harness } from './harness'

/**
 * Books → Purchase / Sales → Orders → editable invoice (orderConversions.ts). The order never posts and never changes;
 * the invoice posts only when confirmed; partial / multiple invoices, duplicate and concurrent submits, overrides,
 * and cancel / alter of an invoice all keep the order's balance right.
 */
let h: Harness
let co = ''
const C = () => `/api/data-entry/companies/${co}`
const L: Record<string, string> = {}

async function ledger(name: string, groupName: string, gstin?: string) {
  const g = await h.run(() => h.prisma.bookkeepingGroup.findFirstOrThrow({ where: { tallyCompanyId: co, name: groupName } }))
  const r = await h.api(`${C()}/ledgers`, { method: 'POST', body: { name, group_id: g.id, ...(gstin ? { gstin } : {}) } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.data.id as string
}
const vouchers = async (type: string) => (await h.api(`${C()}/vouchers?type_codes=${type}&status=all`)).body.data.items as { id: string; status: string }[]

beforeAll(async () => {
  h = await startHarness()
  const c = await h.api('/api/data-entry/companies', { method: 'POST', body: { name: uid('Orders Co'), books_begin_from: '2026-04-01', state: 'Tamil Nadu' } })
  expect(c.status, JSON.stringify(c.body)).toBe(201)
  co = c.body.data.id
  L.supplier = await ledger('Vel Suppliers', 'Sundry Creditors', '33AABCV1111A1Z5')
  L.customer = await ledger('Tiruppur Knit Hub', 'Sundry Debtors', '33AABCT2222B1Z6')
  L.purchases = await ledger('Purchase of goods', 'Purchase Accounts')
  L.sales = await ledger('Sales of goods', 'Sales Accounts')
  L.freight = await ledger('Freight Inward', 'Direct Expenses')
})

describe('purchase order (typed in Books) → purchase invoices', () => {
  let po = ''
  const body = (key: string, lines: unknown[], extra: Record<string, unknown> = {}) => ({
    idempotency_key: key, party_ledger_id: L.supplier, invoice_number: `VS/${key.slice(0, 4)}`, invoice_date: '2026-05-10', place_of_supply: null,
    trade_ledger_id: L.purchases, lines, charges: [], round_off_paise: null, override_reason: null, narration: null, ...extra,
  })
  const laptop = (qty: number, rate = 50_000_00) => ({ order_line: 0, description: 'Laptop', hsn: '8471', unit: 'Nos', qty_milli: qty * 1000, rate_paise: rate, discount_paise: 0, gst_rate_bp: 1800, cess_paise: 0 })
  const convert = (b: unknown) => h.api(`${C()}/orders/voucher/${po}/convert`, { method: 'POST', body: b })
  const order = async () => (await h.api(`${C()}/orders/voucher/${po}`)).body.data

  it('an order voucher posts nothing; the first invoice is edited (quantity, rate, added line, freight) and posts correctly', async () => {
    const units = await h.api(`${C()}/inventory/units`)
    const nos = units.body.data.items.find((u: { name: string }) => u.name === 'Nos')
    const grp = await h.api(`${C()}/inventory/stock-groups`, { method: 'POST', body: { name: 'Computers' } })
    const item = await h.api(`${C()}/inventory/items`, { method: 'POST', body: { name: 'Laptop', stock_group_id: grp.body.data.id, unit_id: nos.id, hsn_code: '8471', gst_rate_bp: 1800 } })
    expect(item.status, JSON.stringify(item.body)).toBe(201)
    const r = await h.api(`${C()}/vouchers`, { method: 'POST', body: {
      voucher_type_code: 'purchase_order', date: '2026-05-01', party_ledger_id: L.supplier,
      items: [{ stock_item_id: item.body.data.id, direction: 'in', qty_milli: 3_000, rate_paise: 50_000_00, amount_paise: 150_000_00, gst_rate_bp: 1800, cgst_paise: 13_500_00, sgst_paise: 13_500_00, igst_paise: 0 }],
    } })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    po = r.body.data.id
    const before = (await h.api(`${C()}/vouchers/${po}`)).body.data
    expect(await vouchers('purchase')).toHaveLength(0)
    const tb = (await h.api(`${C()}/reports/trial-balance?from=2026-04-01&to=2027-03-31`)).body.data.totals
    expect([tb.closingDebitPaise, tb.closingCreditPaise]).toEqual([0, 0]) // the order is not in the trial balance

    const list = (await h.api(`${C()}/orders?kind=purchase`)).body.data.items
    expect(list).toEqual([expect.objectContaining({ source: 'voucher', refId: po, status: 'pending', orderValuePaise: 150_000_00, remainingPaise: 150_000_00 })])

    const inv = await convert(body(randomUUID(), [
      laptop(2, 49_000_00),
      { order_line: null, description: 'Laptop bag', hsn: '4202', unit: 'Nos', qty_milli: 2_000, rate_paise: 1_000_00, discount_paise: 200_00, gst_rate_bp: 1800, cess_paise: 0 },
    ], { charges: [{ label: 'Freight', ledger_id: L.freight, amount_paise: 500_00, gst_rate_bp: 1800 }] }))
    expect(inv.status, JSON.stringify(inv.body)).toBe(201)
    const v = inv.body.data.voucher
    // 2 × 49,000 + (2 × 1,000 − 200) = 99,800 taxable lines; freight 500; GST 18% within Tamil Nadu = 9% + 9%.
    const lines = 99_800_00, freight = 500_00, half = Math.round((lines + freight) * 0.09)
    expect(v).toMatchObject({ voucher_type_code: 'purchase', reference_number: expect.stringMatching(/^VS\//), grand_total_paise: lines + freight + 2 * half })
    const amt = (id: string, side: string) => v.entries.filter((e: { ledger_id: string; entry_type: string }) => e.ledger_id === id && e.entry_type === side).reduce((n: number, e: { amount_paise: number }) => n + e.amount_paise, 0)
    expect(amt(L.purchases, 'dr')).toBe(lines)
    expect(amt(L.freight, 'dr')).toBe(freight)
    expect(amt(L.supplier, 'cr')).toBe(lines + freight + 2 * half)
    expect(v.narration).toMatch(/Against purchase order/)

    // The order is untouched, and now partly converted: 1 laptop left.
    const after = (await h.api(`${C()}/vouchers/${po}`)).body.data
    expect([after.status, after.version, after.grand_total_paise]).toEqual([before.status, before.version, before.grand_total_paise])
    const o = await order()
    expect(o.balance.status).toBe('partial')
    expect(o.balance.lines[0]).toMatchObject({ billedQtyMilli: 2_000, remainingQtyMilli: 1_000 })
    expect(o.conversions).toHaveLength(1)
  })

  it('two people converting the last laptop at once: one invoice posts, the other is told it exceeds; a double submit posts once', async () => {
    const k1 = randomUUID(), k2 = randomUUID()
    const [x, y] = await Promise.all([convert(body(k1, [laptop(1)])), convert(body(k2, [laptop(1)]))])
    expect([x.status, y.status].sort()).toEqual([201, 422])
    const [won, lost] = x.status === 201 ? [x, y] : [y, x]
    expect(JSON.stringify(lost.body)).toMatch(/exceeds_order/)
    const again = await convert(body(won === x ? k1 : k2, [laptop(1)]))
    expect(again.status).toBe(200)
    expect(again.body.data).toMatchObject({ duplicate: true, voucher: { id: won.body.data.voucher.id } })
    const o = await order()
    expect(o.balance.status).toBe('converted')
    expect(o.conversions).toHaveLength(2)
    expect(await vouchers('purchase')).toHaveLength(2)
  })

  it('billing beyond the order needs a reason; cancelling an invoice gives its quantity back; an altered invoice is noticed', async () => {
    const extra = await convert(body(randomUUID(), [laptop(1)], { override_reason: 'Supplier sent one extra, accepted' }))
    expect(extra.status, JSON.stringify(extra.body)).toBe(201)
    let o = await order()
    expect(o.conversions.at(-1)).toMatchObject({ overrideReason: 'Supplier sent one extra, accepted', invoiceStatus: 'active' })

    // Cancel the second invoice (the 1 laptop): that laptop is back on the order.
    const second = o.conversions[1].invoiceVoucherId
    expect((await h.api(`${C()}/vouchers/${second}/cancel`, { method: 'POST', body: { reason: 'wrong bill' } })).status).toBe(200)
    await h.api(`${C()}/vouchers/${extra.body.data.voucher.id}/cancel`, { method: 'POST', body: { reason: 'test' } })
    o = await order()
    expect(o.balance.status).toBe('partial')
    expect(o.balance.lines[0]).toMatchObject({ billedQtyMilli: 2_000, remainingQtyMilli: 1_000 })
    expect(o.conversions.map((c: { invoiceStatus: string }) => c.invoiceStatus)).toEqual(['active', 'cancelled', 'cancelled'])

    // Alter the first invoice in Books (its narration): the order notices and counts it at its value in Books now.
    const first = (await h.api(`${C()}/vouchers/${o.conversions[0].invoiceVoucherId}`)).body.data
    const patch = {
      voucher_type_code: 'purchase', date: first.date, voucher_number: first.voucher_number, reference_number: first.reference_number, narration: 'altered',
      party_ledger_id: first.party_ledger_id, round_off_paise: first.round_off_paise,
      entries: first.entries.map((e: { ledger_id: string; entry_type: string; amount_paise: number; is_party_ledger: boolean; bill_allocations: { bill_ref: string; method: string; amount_paise: number }[] }) => ({
        ledger_id: e.ledger_id, entry_type: e.entry_type, amount_paise: e.amount_paise, is_party_ledger: e.is_party_ledger,
        bill_allocations: e.bill_allocations.length ? e.bill_allocations.map((b) => ({ bill_ref: b.bill_ref, method: b.method, amount_paise: b.amount_paise })) : undefined,
      })),
    }
    const altered = await h.api(`${C()}/vouchers/${first.id}`, { method: 'PATCH', body: patch })
    expect(altered.status, JSON.stringify(altered.body)).toBe(200)
    o = await order()
    expect(o.conversions[0]).toMatchObject({ altered: true, invoiceStatus: 'active' })
    expect(o.balance.billedPaise).toBe(first.taxable_value_paise)
  })
})

describe("sales order (a client's document) → sales invoice", () => {
  it('the document posts nothing and is never changed; a partial invoice posts as a sales voucher', async () => {
    const client = await h.client(uid('SO Client'))
    await h.prisma.bookkeepingCompany.update({ where: { id: co }, data: { clientId: client.id } })
    const id = randomUUID()
    const result = {
      note: 'Sales order SO-002', filed: 'reference' as const,
      order: {
        form: 'sales_order', order_no: 'SO-002', date: '18/10/2026', party: 'Tiruppur Knit Hub', party_gstin: '33AABCT2222B1Z6', place_of_supply: '',
        lines: [{ description: 'Barcode label printer', hsn: '8443', qty: '5', unit: 'Nos', rate: '12,000', discount: '', gst_rate: '18', amount: '60,000' }],
        charges: [], advance: '', total: '70,800',
      },
    }
    await withFirm(h.firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId: h.firmId, clientId: client.id, fileName: 'SO-002 Tiruppur.pdf', mime: 'application/pdf', bytes: 10, fileKey: `t/${id}`, status: 'sorted', docType: 'sales_order', typeSource: 'ai', result }))
    expect(await vouchers('sales')).toHaveLength(0)

    const list = (await h.api(`${C()}/orders?kind=sales`)).body.data.items
    expect(list).toEqual([expect.objectContaining({ source: 'document', refId: id, number: 'SO-002', status: 'pending', orderValuePaise: 60_000_00 })])
    const d = (await h.api(`${C()}/orders/document/${id}`)).body.data
    expect(d.order).toMatchObject({ kind: 'sales', partyLedgerId: L.customer, lines: [expect.objectContaining({ qtyMilli: 5_000, ratePaise: 12_000_00 })] })

    const inv = await h.api(`${C()}/orders/document/${id}/convert`, { method: 'POST', body: {
      idempotency_key: randomUUID(), party_ledger_id: L.customer, invoice_number: 'DV/26-27/120', invoice_date: '2026-10-25', place_of_supply: null,
      trade_ledger_id: L.sales, round_off_paise: null, override_reason: null, narration: null, charges: [],
      lines: [{ order_line: 0, description: 'Barcode label printer', hsn: '8443', unit: 'Nos', qty_milli: 3_000, rate_paise: 12_000_00, discount_paise: 0, gst_rate_bp: 1800, cess_paise: 0 }],
    } })
    expect(inv.status, JSON.stringify(inv.body)).toBe(201)
    const v = inv.body.data.voucher
    expect(v).toMatchObject({ voucher_type_code: 'sales', voucher_number: 'DV/26-27/120', reference_number: 'SO-002', grand_total_paise: 36_000_00 + 2 * 3_240_00 })
    expect(v.entries.find((e: { ledger_id: string }) => e.ledger_id === L.customer)).toMatchObject({ entry_type: 'dr', amount_paise: 42_480_00 })
    expect(v.entries.find((e: { ledger_id: string }) => e.ledger_id === L.sales)).toMatchObject({ entry_type: 'cr', amount_paise: 36_000_00 })

    const after = (await h.api(`${C()}/orders/document/${id}`)).body.data
    expect(after.balance).toMatchObject({ status: 'partial', remainingPaise: 24_000_00 })
    const [doc] = await withFirm(h.firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id)))
    expect(doc!.result).toEqual(result) // the original document and its read are untouched
  })
})
