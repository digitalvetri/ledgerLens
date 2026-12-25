/** User login · Vouchers: list and correct the vouchers of their own Books. Real database. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { clients, closeAppDb, eq, firms, transactions, withFirm } from '@ledgerlens/db'
import { makeFirm } from '@ledgerlens/db/testkit'
import { insertEntry } from '@ledgerlens/server'
import type { OwnerContext } from '../../../owner/server/owner'
import { syncClientToBooks } from '../autoBooks'
import { deleteOwnerVoucher } from '../ownerDelete'
import { ownerCaption } from '../voucherCaption'
import { editOwnerVoucher, getOwnerVoucher, listOwnerVouchers } from '../ownerVouchers'

type Biz = { firmId: string; ownerId: string; clientId: string }
const ctx = (b: Biz) => ({
  ...b, clientName: 'V Stores', role: 'owner', impersonating: false, user: { id: b.ownerId, name: 'V', email: 'v@test.local' }, firm: { kind: 'user' },
  db: (fn: never) => withFirm(b.firmId, fn, { userId: b.ownerId }), can: () => true,
}) as unknown as OwnerContext

async function business(): Promise<Biz> {
  const { firmId, ownerId } = await makeFirm({ name: 'V Stores' })
  const clientId = await withFirm(firmId, async (tx) => {
    await tx.update(firms).set({ kind: 'user' }).where(eq(firms.id, firmId))
    const [c] = await tx.insert(clients).values({ firmId, name: 'V Stores' }).returning({ id: clients.id })
    return c.id
  })
  return { firmId, ownerId, clientId }
}
const pay = (b: Biz, amountPaise: number, narration: string) => withFirm(b.firmId, (tx) => insertEntry(tx, {
  firmId: b.firmId, clientId: b.clientId, source: 'manual', direction: 'outflow', amountPaise, txnAt: new Date('2026-12-10T12:00:00+05:30'), partyName: 'Ravi', narration, paymentAccount: 'Cash', reviewState: 'approved',
} as never, null))

let a: Biz, other: Biz
beforeAll(async () => {
  a = await business(); other = await business()
  await pay(a, 5_000_00, 'Shop rent'); await pay(a, 120_00, 'Tea expenses')
  await syncClientToBooks(a.firmId, a.clientId)
})
afterAll(closeAppDb)

const edit = (v: Awaited<ReturnType<typeof getOwnerVoucher>>, amountPaise: number, extra = {}) =>
  ({ version: v.version, date: v.date, reference: v.reference, narration: v.narration, lines: v.lines.map((l) => ({ id: l.id, ledgerId: l.ledgerId, side: l.side, amountPaise })), ...extra })

describe('User login vouchers', () => {
  it('lists, searches and filters by type; empty before there are Books', async () => {
    const all = await listOwnerVouchers(ctx(a))
    expect(all.items.map((v) => v.amountPaise).sort((x, y) => x - y)).toEqual([120_00, 5_000_00])
    expect((await listOwnerVouchers(ctx(a), { q: 'rent' })).total).toBe(1)
    expect((await listOwnerVouchers(ctx(a), { type: 'sales' })).total).toBe(0)
    expect(await listOwnerVouchers(ctx(other))).toEqual({ items: [], total: 0 })
  })

  it('a correction is saved, and the next automatic sync leaves it alone', async () => {
    const id = (await listOwnerVouchers(ctx(a), { q: 'rent' })).items[0].id
    const v = await getOwnerVoucher(ctx(a), id)
    await editOwnerVoucher(ctx(a), id, edit(v, 5_500_00, { date: '2026-12-11', narration: 'Shop rent December' }))
    await syncClientToBooks(a.firmId, a.clientId)
    const after = await getOwnerVoucher(ctx(a), id)
    expect(after).toMatchObject({ date: '2026-12-11', narration: 'Shop rent December', amountPaise: 5_500_00, status: 'active', number: v.number })
    expect(after.lines.map((l) => [l.ledgerId, l.side])).toEqual(v.lines.map((l) => [l.ledgerId, l.side]))
    expect((await listOwnerVouchers(ctx(a))).total).toBe(2)
    // The screen that was still open on the old version does not overwrite it.
    await expect(editOwnerVoucher(ctx(a), id, edit(v, 1_00))).rejects.toMatchObject({ status: 409 })
  })

  it('refuses unequal sides, an account of someone else, and another business’s voucher', async () => {
    const id = (await listOwnerVouchers(ctx(a), { q: 'tea' })).items[0].id
    const v = await getOwnerVoucher(ctx(a), id)
    const e = edit(v, 120_00)
    await expect(editOwnerVoucher(ctx(a), id, { ...e, lines: [{ ...e.lines[0], amountPaise: 1_00 }, e.lines[1]] })).rejects.toMatchObject({ status: 400 })
    await expect(editOwnerVoucher(ctx(a), id, { ...e, lines: [{ ...e.lines[0], ledgerId: '00000000-0000-4000-8000-000000000000' }, e.lines[1]] })).rejects.toMatchObject({ status: 422 })
    await expect(getOwnerVoucher(ctx(other), id)).rejects.toMatchObject({ status: 404 })
    await expect(editOwnerVoucher(ctx(other), id, e)).rejects.toMatchObject({ status: 404 })
    expect((await getOwnerVoucher(ctx(a), id)).version).toBe(v.version)
  })

  it('a changed note moves the account; a change to anything else is left to the ordinary save', async () => {
    const b = await business()
    await pay(b, 300_00, 'Shop rent')
    await syncClientToBooks(b.firmId, b.clientId)
    const [firm] = await withFirm(b.firmId, (tx) => tx.select().from(firms).where(eq(firms.id, b.firmId)))
    const o = { ...ctx(b), firm } as OwnerContext
    const v = await getOwnerVoucher(o, (await listOwnerVouchers(o)).items[0].id)
    expect(await ownerCaption(o, v.id, edit(v, 300_00))).toBeNull()
    expect(await ownerCaption(o, v.id, edit(v, 310_00, { narration: 'Tea for staff' }))).toBeNull()
    expect(await ownerCaption(o, v.id, edit(v, 300_00, { narration: 'Tea for staff' }))).toMatchObject({ version: expect.any(Number) })
    const all = await listOwnerVouchers(ctx(b))
    expect(all.total).toBe(1)
    const now = await getOwnerVoucher(ctx(b), all.items[0].id)
    expect(now).toMatchObject({ narration: 'Tea for staff', amountPaise: 300_00, status: 'active' })
    expect(now.lines.find((l) => l.side === 'dr')!.ledger).toBe('Staff Welfare')
  })

  it('a typed name moves only this voucher: to a new account in the same group, or to the one with that name', async () => {
    const b = await business()
    await pay(b, 100_00, 'Shop rent'); await pay(b, 200_00, 'Shop rent')
    await syncClientToBooks(b.firmId, b.clientId)
    const [one, two] = (await listOwnerVouchers(ctx(b))).items
    const open = (id: string) => getOwnerVoucher(ctx(b), id)
    const named = (v: Awaited<ReturnType<typeof open>>, side: 'dr' | 'cr', name: string) => ({ ...edit(v, v.amountPaise), lines: v.lines.map((l) => ({ id: l.id, ledgerId: l.ledgerId, side: l.side, amountPaise: l.amountPaise, ...(l.side === side ? { name } : {}) })) })
    const dr = (v: Awaited<ReturnType<typeof open>>) => v.lines.find((l) => l.side === 'dr')!
    const before = await open(one.id), other = await open(two.id)
    expect(before.ledgers.find((l) => l.id === before.lines.find((x) => x.side === 'cr')!.ledgerId)?.fixed).toBe(true)
    expect(before.ledgers.find((l) => l.id === dr(before).ledgerId)?.fixed).toBe(false)

    await editOwnerVoucher(ctx(b), one.id, named(before, 'dr', '  Godown   Rent '))
    await syncClientToBooks(b.firmId, b.clientId)
    const after = await open(one.id)
    expect(dr(after).ledger).toBe('Godown Rent')
    expect(dr(await open(two.id)).ledger).toBe(dr(other).ledger)

    // The same name in other letters is the same account, not a second one.
    await editOwnerVoucher(ctx(b), two.id, named(await open(two.id), 'dr', 'godown rent'))
    expect(dr(await open(two.id)).ledgerId).toBe(dr(after).ledgerId)
    // Cash is chosen, never typed.
    await expect(editOwnerVoucher(ctx(b), one.id, named(await open(one.id), 'cr', 'My purse'))).rejects.toMatchObject({ status: 400 })
  })

  it('a deleted voucher leaves the books for good, and the sync does not post it again', async () => {
    const id = (await listOwnerVouchers(ctx(a), { q: 'tea' })).items[0].id
    await expect(deleteOwnerVoucher(ctx(other), id)).rejects.toMatchObject({ status: 404 })
    await deleteOwnerVoucher(ctx(a), id)
    await syncClientToBooks(a.firmId, a.clientId)
    expect((await listOwnerVouchers(ctx(a))).items.some((v) => v.id === id || v.amountPaise === 120_00)).toBe(false)
    await expect(getOwnerVoucher(ctx(a), id)).rejects.toMatchObject({ status: 404 })
    await expect(deleteOwnerVoucher(ctx(a), id)).rejects.toMatchObject({ status: 404 })
  })

  it('a deleted voucher does not count: the next one takes its number, and no history of it is kept', async () => {
    const mine = await business(), firm = await business()
    await withFirm(firm.firmId, (tx) => tx.update(firms).set({ kind: 'firm' }).where(eq(firms.id, firm.firmId)))
    const numbers = async (b: Biz) => (await listOwnerVouchers(ctx(b))).items.map((v) => v.number).sort()
    for (const [b, want] of [[mine, ['PAY-0001', 'PAY-0002']], [firm, ['PAY-0001', 'PAY-0004']]] as const) {
      for (const [paise, what] of [[11_00, 'tea'], [12_00, 'coffee'], [13_00, 'snacks']] as const) { await pay(b, paise, what); await syncClientToBooks(b.firmId, b.clientId) }
      expect(await numbers(b)).toEqual(['PAY-0001', 'PAY-0002', 'PAY-0003'])
      const gone = (await listOwnerVouchers(ctx(b))).items.filter((v) => v.number !== 'PAY-0001')
      // (A firm's own delete cancels and keeps it.)
      for (const v of gone) {
        if (b === mine) await deleteOwnerVoucher(ctx(b), v.id)
        else await withFirm(b.firmId, (tx) => tx.update(transactions).set({ reviewState: 'rejected' }).where(eq(transactions.amountPaise, v.amountPaise)))
      }
      await pay(b, 14_00, 'milk'); await syncClientToBooks(b.firmId, b.clientId)
      expect(await numbers(b)).toEqual(want)
      for (const v of gone) {
        if (b === mine) await expect(getOwnerVoucher(ctx(b), v.id)).rejects.toMatchObject({ status: 404 })
        else expect((await getOwnerVoucher(ctx(b), v.id)).status).toBe('cancelled')
      }
    }
  })
})
