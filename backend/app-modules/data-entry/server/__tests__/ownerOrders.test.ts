/** User login · Orders: write a purchase order, make purchase invoices from it, the order stays. Real database. */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { clients, closeAppDb, eq, firms, withFirm } from '@ledgerlens/db'
import { makeFirm } from '@ledgerlens/db/testkit'
import type { OwnerContext } from '../../../owner/server/owner'
import { deleteOwnerVoucher } from '../ownerDelete'
import { convertOwnerOrder, createOwnerOrder, deleteOwnerOrder, getOwnerOrder, listOwnerOrders } from '../ownerOrders'
import { getOwnerVoucher, inOwnerBooks, listOwnerVouchers } from '../ownerVouchers'
import { ledgerBalances } from '../engine/balances'

type Biz = { firmId: string; ownerId: string; clientId: string }
const ctx = (b: Biz) => ({
  ...b, clientName: 'PO Stores', role: 'owner', impersonating: false, user: { id: b.ownerId, name: 'P', email: 'p@test.local' }, firm: { kind: 'user' },
  db: (fn: never) => withFirm(b.firmId, fn, { userId: b.ownerId }), can: () => true,
}) as unknown as OwnerContext
async function business(): Promise<Biz> {
  const { firmId, ownerId } = await makeFirm({ name: 'PO Stores' })
  const clientId = await withFirm(firmId, async (tx) => {
    await tx.update(firms).set({ kind: 'user' }).where(eq(firms.id, firmId))
    const [c] = await tx.insert(clients).values({ firmId, name: 'PO Stores' }).returning({ id: clients.id })
    return c.id
  })
  return { firmId, ownerId, clientId }
}
const balance = (b: Biz, name: string) => inOwnerBooks(ctx(b), null, async (_s, id) => (await ledgerBalances(id, {})).find((l) => l.ledgerName === name)?.closingPaise ?? 0)

let a: Biz, other: Biz, po = ''
beforeAll(async () => { a = await business(); other = await business() })
afterAll(closeAppDb)

const line = (qty: number, extra = {}) => ({ orderLine: 0, description: 'Rice bag', qtyMilli: qty * 1000, ratePaise: 1_000_00, gstRateBp: 0, ...extra })
const bill = (lines: unknown[], extra = {}) => ({ key: randomUUID(), supplier: 'Ram Traders', billNo: `RT/${randomUUID().slice(0, 5)}`, billDate: '2026-12-20', lines, ...extra })

describe('User login orders', () => {
  it('the first thing a new user does can be an order; it moves no money and is not among the vouchers', async () => {
    expect((await listOwnerOrders(ctx(a))).items).toEqual([])
    const r = await createOwnerOrder(ctx(a), { supplier: 'Ram Traders', date: '2026-12-10', lines: [{ description: 'Rice bag', qtyMilli: 10_000, ratePaise: 1_000_00 }] })
    expect(r.number).toMatch(/^PO-/)
    po = r.id
    const l = await listOwnerOrders(ctx(a))
    expect(l.items).toEqual([expect.objectContaining({ refId: po, party: 'Ram Traders', status: 'pending', orderValuePaise: 10_000_00, remainingPaise: 10_000_00 })])
    expect([l.suppliers, l.products]).toEqual([['Ram Traders'], ['Rice bag']])
    expect((await listOwnerVouchers(ctx(a))).total).toBe(0)
    expect(await balance(a, 'Ram Traders')).toBe(0)
  })

  it('part of it becomes a purchase invoice: Purchases and Payables move, the order stays with the rest', async () => {
    const b = bill([line(4)], { charges: [{ label: 'Freight', amountPaise: 200_00 }] })
    const inv = await convertOwnerOrder(ctx(a), 'voucher', po, b)
    expect(inv.totalPaise).toBe(4_200_00)
    // The same form sent twice makes one bill.
    expect((await convertOwnerOrder(ctx(a), 'voucher', po, b)).id).toBe(inv.id)
    expect([await balance(a, 'Ram Traders'), await balance(a, 'Purchases'), await balance(a, 'Freight')]).toEqual([-4_200_00, 4_000_00, 200_00])
    const d = await getOwnerOrder(ctx(a), 'voucher', po)
    expect(d.order.lines[0]).toMatchObject({ description: 'Rice bag', qtyMilli: 10_000 })
    expect([d.balance.status, d.balance.lines[0].remainingQtyMilli, d.conversions.length]).toEqual(['partial', 6_000, 1])
    expect((await listOwnerVouchers(ctx(a))).items).toEqual([expect.objectContaining({ id: inv.id, type: 'purchase', party: 'Ram Traders' })])
  })

  it('more than is left needs a reason; the rest completes the order, which is still listed', async () => {
    await expect(convertOwnerOrder(ctx(a), 'voucher', po, bill([line(7)]))).rejects.toMatchObject({ status: 422 })
    await convertOwnerOrder(ctx(a), 'voucher', po, bill([line(6)]))
    expect((await listOwnerOrders(ctx(a))).items).toEqual([expect.objectContaining({ refId: po, status: 'converted', orderValuePaise: 10_000_00, remainingPaise: 0, invoices: 2 })])
    await convertOwnerOrder(ctx(a), 'voucher', po, bill([line(1)], { reason: 'One extra, accepted' }))
  })

  it('an order with invoices is kept; deleting an invoice in Vouchers gives its quantity back', async () => {
    await expect(deleteOwnerOrder(ctx(a), po)).rejects.toMatchObject({ status: 409 })
    for (const v of (await listOwnerVouchers(ctx(a))).items) await deleteOwnerVoucher(ctx(a), v.id)
    const d = await getOwnerOrder(ctx(a), 'voucher', po)
    expect([d.balance.status, d.conversions.length, d.balance.lines[0].remainingQtyMilli]).toEqual(['pending', 0, 10_000])
    expect(await balance(a, 'Ram Traders')).toBe(0)
    await deleteOwnerOrder(ctx(a), po)
    expect((await listOwnerOrders(ctx(a))).items).toEqual([])
  })

  it('GST: with the states unknown the user says which; the tax goes to the input accounts', async () => {
    const r = await createOwnerOrder(ctx(a), { supplier: 'Vel Mills', number: 'MY-7', date: '2026-12-10', lines: [{ description: 'Cloth', qtyMilli: 1_500, ratePaise: 100_00, gstRateBp: 500 }] })
    expect(r.number).toBe('MY-7')
    expect((await getOwnerOrder(ctx(a), 'voucher', r.id)).interState).toBeNull()
    const b = bill([line(1.5, { description: 'Cloth', ratePaise: 100_00, gstRateBp: 500 })], { supplier: 'Vel Mills' })
    await expect(convertOwnerOrder(ctx(a), 'voucher', r.id, b)).rejects.toMatchObject({ status: 422 })
    const inv = await convertOwnerOrder(ctx(a), 'voucher', r.id, { ...b, otherState: false })
    const v = await getOwnerVoucher(ctx(a), inv.id)
    expect(v.lines.filter((l) => /cgst|sgst/i.test(l.ledger)).map((l) => [l.side, l.amountPaise])).toEqual([['dr', 3_75], ['dr', 3_75]])
    expect(await balance(a, 'Vel Mills')).toBe(-inv.totalPaise)
  })

  it('a supplier named like a bank or expense is refused, and nobody sees another business’s order', async () => {
    await expect(createOwnerOrder(ctx(a), { supplier: 'purchases', date: '2026-12-10', lines: [{ description: 'X', qtyMilli: 1000, ratePaise: 1 }] })).rejects.toMatchObject({ status: 400 })
    const id = (await listOwnerOrders(ctx(a))).items[0].refId
    await createOwnerOrder(ctx(other), { supplier: 'Z', date: '2026-12-10', lines: [{ description: 'X', qtyMilli: 1000, ratePaise: 100 }] })
    await expect(getOwnerOrder(ctx(other), 'voucher', id)).rejects.toMatchObject({ status: 404 })
    await expect(convertOwnerOrder(ctx(other), 'voucher', id, bill([line(1)]))).rejects.toMatchObject({ status: 404 })
  })

  it('an order dated in an older year than the books, or with no items, is told plainly', async () => {
    await expect(createOwnerOrder(ctx(a), { supplier: 'Q', date: '2026-12-10', lines: [] })).rejects.toThrow(/at least one item/)
    await expect(createOwnerOrder(ctx(a), { supplier: 'Q', date: '2020-01-10', lines: [{ description: 'X', qtyMilli: 1000, ratePaise: 100 }] })).rejects.toMatchObject({ status: expect.any(Number) })
  })
})
