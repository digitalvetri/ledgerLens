/**
 * Manual (clients.books_auto_post = false): documents write nothing to Books by themselves; "Copy to Books" sends what
 * is not there yet, and the import marks those entries as in Books.
 */
import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { clients, deCapturePostings, eq, transactions, withFirm } from '@ledgerlens/db'
import type { BookEntry } from '@ledgerlens/core/books-model'
import type { Session } from '../lib/auth'
import { BookkeepingCompanyService as Co } from '../services/BookkeepingCompanyService'
import { BookkeepingBootstrapService } from '../services/BookkeepingBootstrapService'
import { BookkeepingDataService as Data } from '../services/BookkeepingDataService'
import { syncClientToBooks } from '../autoBooks'
import { fileOpeningBalances } from '../autoOpenings'
import { filePayroll } from '../autoPayroll'
import { fileAssets } from '../autoAssets'
import { postTdsRows } from '../autoTds'
import { postGstSetOff, postItcHold, releaseItcHold } from '../autoGst'
import { addCopiedYears, linkCopied, yearNotes } from '../manualBooks'
import { MANUAL_NOTE, notInBooks } from '../../../ledger/server/manual'
import { buildAuditosFiles } from '../../../ledger/ui/auditos-export'
import { parseCsv } from '../../ui-auditos/ui'
import { startHarness, uid, type Harness } from './harness'

let h: Harness
let clientId = ''
let companyId = ''
const E: Record<string, BookEntry> = {}
const inFirm = <T,>(fn: Parameters<typeof withFirm<T>>[1]) => withFirm(h.firmId, fn, { userId: h.owner.userId })
const waiting = () => inFirm((tx) => notInBooks(tx, h.firmId, clientId))

async function entry(o: Partial<BookEntry> & Pick<BookEntry, 'amountPaise' | 'direction'>, set: Partial<typeof transactions.$inferInsert> = {}): Promise<BookEntry> {
  const shortId = randomUUID().slice(0, 8)
  const txnAt = o.txnAt ?? '2026-11-20T08:00:00Z'
  const [t] = await inFirm((tx) => tx.insert(transactions).values({
    firmId: h.firmId, clientId, shortId, source: 'manual', reviewState: 'auto_approved', txnStatus: 'success', txnAt: new Date(txnAt),
    amountPaise: o.amountPaise, direction: o.direction === 'in' ? 'inflow' : 'outflow', partyName: o.partyName ?? null, transferId: o.transferId ?? null, ...set,
  }).returning({ id: transactions.id }))
  return { id: t!.id, shortId, txnAt, partyName: null, narration: null, accountId: 'bank1', bookAccountId: 'bank1', isCash: false, tally: 'unchecked', source: 'manual', groupId: null, utr: null, transferId: null, proofs: [], ...o } as BookEntry
}

/** What the import page does with the two files, as the signed-in person. */
async function copy(list: BookEntry[], known = list) {
  const s: Session = { ...h.owner.session, space: 'auditos' }
  const f = buildAuditosFiles(list, (id) => (id === 'cash' ? 'Cash' : 'HDFC Bank'), known)
  return h.run(async () => {
    await Data.commitImport(s, companyId, 'ledgers', parseCsv(f.ledgers).rows)
    const rows = parseCsv(f.vouchers).rows
    const out = await Data.commitImport(s, companyId, 'vouchers', rows) as { posted: number; skipped_existing: number; failed: number; voucher_ids: Record<string, string> }
    return { ...out, linked: await linkCopied(h.firmId, companyId, h.owner.userId, rows, out.voucher_ids), rows }
  })
}
const postings = () => inFirm((tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.tallyCompanyId, companyId)))

beforeAll(async () => {
  h = await startHarness()
  clientId = (await h.client(uid('Manual'))).id
  await inFirm((tx) => tx.update(clients).set({ booksAutoPost: false }).where(eq(clients.id, clientId)))
  companyId = await h.run(async () => {
    const co = await Co.create({ ...h.owner.session, space: 'auditos' }, { name: uid('Manual Books'), booksBeginFrom: '2026-04-01', clientId } as never)
    await BookkeepingBootstrapService.ensure(co.id)
    return co.id
  })
})

describe('Manual', () => {
  it('no document writes to Books', async () => {
    const tb = [['Trial balance as on 31-03-2026'], ['Ledger', 'Debit', 'Credit'], ['Cash', '100', ''], ['Capital', '', '100']]
    expect(await fileOpeningBalances(h.firmId, clientId, 'x', [{ rows: tb }], 'trial_balance')).toMatchObject({ state: 'held', note: MANUAL_NOTE })
    expect(await filePayroll(h.firmId, clientId, 'x', [], 'salary.xlsx')).toEqual({ state: 'held', note: MANUAL_NOTE })
    expect(await fileAssets(h.firmId, clientId, randomUUID(), {} as never)).toEqual({ state: 'held', note: MANUAL_NOTE })
    expect(await postTdsRows(h.firmId, clientId, randomUUID(), [])).toEqual({ posted: 0, notes: [MANUAL_NOTE] })
    expect([await postGstSetOff(h.firmId, clientId, '2026-04-30'), await postItcHold(h.firmId, clientId, []), await releaseItcHold(h.firmId, clientId, [], '2026-04-30')]).toEqual([MANUAL_NOTE, MANUAL_NOTE, MANUAL_NOTE])
    expect(await h.run(() => h.prisma.bookkeepingVoucher.count({ where: { tallyCompanyId: companyId } }))).toBe(0)
  })

  it('entries wait in the Ledger, are copied once, and are then marked as in Books', async () => {
    E.a = await entry({ amountPaise: 5_000, direction: 'out', partyName: 'Ravi', caption: 'rent' } as never)
    E.b = await entry({ amountPaise: 7_000, direction: 'in', partyName: 'Selvi', caption: 'sale' } as never)
    const tr = randomUUID()
    E.out = await entry({ amountPaise: 9_000, direction: 'out', transferId: tr, txnAt: '2026-11-21T08:00:00Z' })
    E.inn = await entry({ amountPaise: 9_000, direction: 'in', transferId: tr, txnAt: '2026-11-21T08:00:00Z', accountId: null, bookAccountId: 'cash', isCash: true })
    await entry({ amountPaise: 1_000, direction: 'out' }, { reviewState: 'needs_review' })
    expect(await syncClientToBooks(h.firmId, clientId)).toMatchObject({ state: 'off', posted: 0 })
    expect(await waiting()).toEqual({ count: 4, from: '2026-11-20', to: '2026-11-21' })

    expect(await copy([E.a])).toMatchObject({ posted: 1, linked: 1 })
    expect((await waiting()).count).toBe(3)
    expect(await copy(Object.values(E)), 'the contra links both of its sides').toMatchObject({ posted: 2, skipped_existing: 1, failed: 0, linked: 3 })
    expect((await waiting()).count).toBe(0)
    expect((await postings()).every((p) => p.status === 'posted' && !p.auto && p.voucherId && p.createdByUserId === h.owner.userId)).toBe(true)
    expect(await copy(Object.values(E))).toMatchObject({ posted: 0, linked: 0 })
  })

  it('turned back to auto: what was copied is not posted again', async () => {
    await inFirm((tx) => tx.update(clients).set({ booksAutoPost: true }).where(eq(clients.id, clientId)))
    expect(await syncClientToBooks(h.firmId, clientId)).toMatchObject({ posted: 0, cancelled: 0 })
    await inFirm((tx) => tx.update(clients).set({ booksAutoPost: false }).where(eq(clients.id, clientId)))
  })

  it('two payments that look the same: the second stays waiting, never marked by the first one’s voucher', async () => {
    const x = await entry({ amountPaise: 3_000, direction: 'out', partyName: 'Tea Stall', caption: 'tea' } as never)
    const y = await entry({ amountPaise: 3_000, direction: 'out', partyName: 'Tea Stall', caption: 'tea' } as never)
    expect(await copy([x, y])).toMatchObject({ posted: 1, skipped_existing: 1, linked: 1 })
    expect((await waiting()).count).toBe(1)
  })

  it('its voucher deleted in Books: the entry can be copied again', async () => {
    const before = (await waiting()).count
    const p = (await postings()).find((x) => x.transactionId === E.a!.id)!
    await h.run(() => h.prisma.bookkeepingVoucher.update({ where: { id: p.voucherId! }, data: { status: 'cancelled' } }))
    expect((await waiting()).count).toBe(before + 1)
    expect(await copy([E.a!])).toMatchObject({ posted: 1, linked: 1 })
    expect((await waiting()).count).toBe(before)
  })

  it('a row with another day, or a key that is no entry, links nothing', async () => {
    const z = await entry({ amountPaise: 4_000, direction: 'out', partyName: 'Kumar', caption: 'petrol' } as never)
    expect(await copy([{ ...z, txnAt: '2026-11-25T08:00:00Z' }])).toMatchObject({ posted: 1, linked: 0 })
    expect(await copy([{ ...z, shortId: 'V-1', txnAt: '2026-11-26T08:00:00Z' }])).toMatchObject({ posted: 1, linked: 0 })
  })

  it('entries of a year the books do not have: the year is added; a pasted date never adds one', async () => {
    const s: Session = { ...h.owner.session, space: 'auditos' }
    const next = await entry({ amountPaise: 6_000, direction: 'out', partyName: 'Mani', caption: 'rent', txnAt: '2027-04-02T08:00:00Z' } as never)
    const rows = [{ voucher_key: next.shortId, date: '2027-04-02' }, { voucher_key: 'V-9', date: '2052-05-01' }, { voucher_key: 'V-8', date: '2025-05-01' }]
    const says = async (may: boolean) => (await h.run(() => yearNotes(h.firmId, companyId, rows, may))).map((n) => `${n.row} ${n.message}`)
    expect(await says(true)).toEqual([
      '0 Financial year 2027-28 is not in these books yet: Import will add it.',
      '1 These books have no financial year 2052-53: vouchers dated in it will not go in.',
      '2 These books begin on 2026-04-01: vouchers dated earlier will not go in.',
    ])
    expect((await says(false))[0]).toContain('ask a Senior Associate')
    expect(await copy([next]), 'without the year').toMatchObject({ posted: 0, failed: 1 })
    expect(await h.run(() => addCopiedYears(s, companyId, rows))).toEqual(['2027-28'])
    expect(await h.run(() => addCopiedYears(s, companyId, rows))).toEqual([])
    expect(await copy([next])).toMatchObject({ posted: 1, failed: 0, linked: 1 })
  })

  it('a payment to a supplier whose bill went earlier still settles the supplier', () => {
    const bill = { ...E.a!, id: 'b', shortId: 'b', partyName: 'Anbu Steels', caption: null, amountPaise: 11_800, bill: { kind: 'purchase', billNo: '7', partyGstin: null, taxablePaise: 10_000, cgstPaise: 900, sgstPaise: 900, igstPaise: null } } as unknown as BookEntry
    const pay = { ...E.a!, id: 'p', shortId: 'p', partyName: 'Anbu Steels', caption: null, amountPaise: 11_800 } as unknown as BookEntry
    const dr = (known: BookEntry[]) => parseCsv(buildAuditosFiles([pay], () => 'HDFC Bank', known).vouchers).rows.find((r) => r.dr_cr === 'dr')!.ledger
    expect(dr([bill, pay])).toBe('Anbu Steels')
    expect(dr([pay])).not.toBe('Anbu Steels')
  })
})
