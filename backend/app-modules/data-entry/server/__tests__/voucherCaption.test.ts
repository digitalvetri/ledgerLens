import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { and, bankAccounts, captures, deCapturePostings, deCompanies, eq, firms, transactions, withFirm } from '@ledgerlens/db'
import { startHarness, uid, type Harness } from './harness'
import { syncClientToBooks } from '../autoBooks'
import { followCaption, newWords } from '../voucherCaption'
import { BookkeepingVoucherService } from '../services/BookkeepingVoucherService'
import { runWithDb } from '../lib/prisma'
import type { FirmContext } from '../../../shared/server/context'

/** Books → Alter voucher, only the caption changed: the account follows the new words. */
let h: Harness
beforeAll(async () => { h = await startHarness() })

it('finds the words a person wrote', () => {
  expect(newWords('Sales of Goods · paid to Ravi · UTR 1', 'Goods purchased · paid to Ravi · UTR 1')).toBe('Goods purchased')
  expect(newWords('Sales of Goods · paid to Ravi · purchase of goods · UTR 1', 'paid to Ravi · purchase of goods · UTR 1')).toBe('purchase of goods')
  expect(newWords('Tea · UTR 1', 'Tea · UTR 1')).toBe('')
})

describe('a corrected caption', () => {
  it('moves the voucher to the account it names, even after a hand edit, and never leaves the entry out of Books', async () => {
    const clientId = (await h.client(uid('Cap'))).id
    const at = new Date('2026-11-05T06:00:00Z')
    const user = { userId: h.owner.userId }
    const txId = await withFirm(h.firmId, async (tx) => {
      const [acct] = await tx.insert(bankAccounts).values({ firmId: h.firmId, clientId, bankName: 'HDFC Bank', last4: '4321' }).returning()
      const [c] = await tx.insert(captures).values({ firmId: h.firmId, clientId, waMessageId: `t-${randomUUID()}`, messageTs: at, kind: 'image', caption: 'Sales of Goods', imageKey: `t/${randomUUID()}.webp`, mime: 'image/webp', status: 'extracted' }).returning()
      const [t] = await tx.insert(transactions).values({ firmId: h.firmId, clientId, captureId: c!.id, shortId: randomUUID().slice(0, 8), txnStatus: 'success', txnAt: at, accountId: acct!.id, direction: 'outflow', reviewState: 'auto_approved', amountPaise: 28_000, narration: 'Sales of Goods', partyName: 'RAMESH K', source: 'screenshot' }).returning()
      return t!.id
    }, user)
    await syncClientToBooks(h.firmId, clientId)
    const [co] = await withFirm(h.firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, clientId), eq(deCompanies.space, 'auditos'))), user)
    const posting = async () => (await withFirm(h.firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, txId)), user))[0]!
    const s = { userId: h.owner.userId, firmId: h.firmId, role: 'owner', impersonating: false, space: 'auditos' } as never
    const books = <T>(fn: () => Promise<T>) => withFirm(h.firmId, (tx) => runWithDb({ tx, firmId: h.firmId, userId: h.owner.userId }, fn), user)
    const get = (id: string) => books(() => BookkeepingVoucherService.get(s, co!.id, id))
    const active = () => h.prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: co!.id, status: 'active' } })
    const dr = (v: Awaited<ReturnType<typeof get>>) => v.entries!.filter((e) => e.entry_type === 'dr').map((e) => e.ledger_name)

    const first = (await posting()).voucherId!
    expect(first).toBeTruthy()
    const v = await get(first)
    // Changed by hand once already (what the old screen did: only the text).
    await books(() => BookkeepingVoucherService.update(s, co!.id, first, {
      date: v.date, voucherNumber: v.voucher_number, narration: 'Sales of Goods · paid to RAMESH K · purchase of goods', partyLedgerId: v.party_ledger_id,
      entries: v.entries!.map((e) => ({ ledgerId: e.ledger_id, entryType: e.entry_type, amountPaise: e.amount_paise })),
    } as never))

    const [firm] = await withFirm(h.firmId, (tx) => tx.select().from(firms).where(eq(firms.id, h.firmId)), user)
    const c = { user: { id: h.owner.userId, name: 'T' }, firm, firmId: h.firmId, role: 'owner', db: (fn: never) => withFirm(h.firmId, fn, user) } as unknown as FirmContext
    let id = first
    // "purchase" alone does not say what was bought: the old voucher stays, and the reason is told.
    const bare = await followCaption(c, co!.id, id, 'Sales of Goods · paid to RAMESH K · purchase')
    expect(bare.moved).toBe(false)
    expect(bare.message).toMatch(/not what was bought/)
    expect(await active()).toBe(1)
    // The reason was written before (only its text was kept): saving again, even with just a space more, now moves it.
    const again = await followCaption(c, co!.id, id, 'Sales of Goods · paid to RAMESH K · purchase of goods ')
    expect(again.moved).toBe(true)
    expect(dr(await get(again.voucherId)).join()).toMatch(/purchase/i)
    id = again.voucherId
    for (const [words, ledger] of [['Shop rent', /rent/i], ['Tea for staff', /staff welfare/i], ['Petrol', /fuel|travel|convey|vehicle/i]] as const) {
      const r = await followCaption(c, co!.id, id, words)
      expect(r.moved).toBe(true)
      const now = await get(r.voucherId)
      expect(now.narration).toBe(words)
      expect(now.total_debit_paise).toBe(28_000)
      expect(dr(now).join()).toMatch(ledger)
      expect((await get(id)).status).toBe('cancelled')
      expect(await active()).toBe(1)
      id = r.voucherId
    }
    // The next automatic sync changes nothing.
    await syncClientToBooks(h.firmId, clientId)
    expect((await posting()).voucherId).toBe(id)
    expect(await active()).toBe(1)
    // Words that say nothing: whatever happens, one active voucher stays.
    await followCaption(c, co!.id, id, 'asdf qwer')
    expect(await active()).toBe(1)
    await expect(followCaption(c, randomUUID(), id, 'Rent')).rejects.toThrow('not found')
  })
})
