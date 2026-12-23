import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { and, bankAccounts, bankStatements, captures, clients, deCapturePostings, deCompanies, deVouchers, eq, transactions, withFirm } from '@ledgerlens/db'
import { startHarness, uid, type Harness } from './harness'
import { PROTECTED_VOUCHER, bankLedgerFor, clientsNeedingBooksSync, inBooks, syncClientToBooks, removeEntriesFromBooks } from '../autoBooks'
import { trialBalance } from '../engine/balances'

/**
 * Ledger → Books on its own (autoBooks.ts): a client's Ledger entries are posted into its AuditOS Books company
 * (created when missing) — ledgers validated and imported first, then the voucher. Once only; an edit re-posts, an
 * entry leaving the Ledger cancels its voucher, a voucher already in the books is linked, a refused one is kept
 * as failed with the reason, and the per-client switch stops it.
 */
let h: Harness

async function entry(clientId: string, t: Partial<typeof transactions.$inferInsert> & { caption?: string }) {
  const { caption, ...txn } = t
  return withFirm(h.firmId, async (tx) => {
    const [c] = await tx.insert(captures).values({
      firmId: h.firmId, clientId, waMessageId: `test-${randomUUID()}`, messageTs: new Date('2026-11-12T06:00:00Z'),
      kind: 'image', imageKey: `${h.firmId}/test/${randomUUID()}.webp`, mime: 'image/webp', status: 'extracted', caption: caption ?? null,
    }).returning({ id: captures.id })
    const [r] = await tx.insert(transactions).values({
      firmId: h.firmId, clientId, captureId: c!.id, shortId: randomUUID().slice(0, 8), reviewState: 'auto_approved',
      txnStatus: 'success', txnAt: new Date('2026-11-12T06:00:00Z'), ...txn,
    }).returning({ id: transactions.id })
    return r!.id
  }, { userId: h.owner.userId })
}

const setTxn = (id: string, set: Partial<typeof transactions.$inferInsert>) =>
  withFirm(h.firmId, (tx) => tx.update(transactions).set(set).where(eq(transactions.id, id)), { userId: h.owner.userId })

const companyOf = async (clientId: string) =>
  (await withFirm(h.firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, clientId), eq(deCompanies.space, 'auditos'))), { userId: h.owner.userId }))
const postingsOf = (companyId: string) =>
  withFirm(h.firmId, (tx) => tx.select().from(deCapturePostings).where(eq(deCapturePostings.tallyCompanyId, companyId)), { userId: h.owner.userId })
const vouchersOf = (companyId: string) =>
  h.prisma.bookkeepingVoucher.findMany({ where: { tallyCompanyId: companyId } })

beforeAll(async () => {
  h = await startHarness()
})

describe('Ledger → Books on its own', () => {
  let clientId = ''
  let companyId = ''
  const T: Record<string, string> = {}

  it('creates the Books company and posts each Ledger entry (ledgers first, then the voucher)', async () => {
    clientId = (await h.client(uid('Auto'))).id
    T.pay = await entry(clientId, { direction: 'outflow', amountPaise: 50_000, payeeName: 'Kumar Traders', utr: '512345678901' })
    T.sale = await entry(clientId, { direction: 'inflow', amountPaise: 120_000, payerName: 'Annai Stores', caption: 'sale' })
    T.waiting = await entry(clientId, { direction: 'outflow', amountPaise: 9_900, payeeName: 'Someone', reviewState: 'needs_review' })

    await setTxn(T.pay, { updatedAt: new Date(Date.now() - 5 * 60_000) }) // the sweep leaves just-changed entries to the per-change job
    expect(await clientsNeedingBooksSync(h.firmId)).toContain(clientId)
    const r = await syncClientToBooks(h.firmId, clientId)
    expect(r).toMatchObject({ state: 'synced', createdCompany: true, posted: 2, failed: 0 })

    const [co] = await companyOf(clientId)
    expect(co, 'Books company linked to the client').toBeTruthy()
    companyId = co!.id
    expect(co!.booksBeginFrom).toBe('2026-04-01')

    const vs = await vouchersOf(companyId)
    expect(vs.filter((v) => v.status === 'active')).toHaveLength(2)
    const ledgers = await h.prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId } })
    const names = ledgers.map((l) => l.name)
    // A plain payment (no bill, no caption): nobody said what it was for, so it waits in Suspense — not an expense, not a supplier.
    expect(names).not.toContain('Sundry Expenses')
    expect(names).toEqual(expect.arrayContaining(['Suspense A/c', 'Sales', 'Bank (not known yet)']))
    expect(names).not.toContain('Kumar Traders')

    const ps = await postingsOf(companyId)
    expect(ps.map((p) => p.transactionId).sort()).toEqual([T.pay, T.sale].sort())
    expect(ps.every((p) => p.status === 'posted' && p.auto && p.voucherId)).toBe(true)
    expect(await clientsNeedingBooksSync(h.firmId)).not.toContain(clientId)
  })

  it('never posts the same entry twice', async () => {
    const r = await syncClientToBooks(h.firmId, clientId)
    expect(r).toMatchObject({ posted: 0, linked: 0, failed: 0, cancelled: 0 })
    expect((await vouchersOf(companyId)).filter((v) => v.status === 'active')).toHaveLength(2)
  })

  it('an edited entry: the old voucher is cancelled and a new one posted', async () => {
    const before = (await postingsOf(companyId)).find((p) => p.transactionId === T.pay)!
    await setTxn(T.pay, { amountPaise: 55_000 })
    const r = await syncClientToBooks(h.firmId, clientId)
    expect(r).toMatchObject({ posted: 1, cancelled: 1, failed: 0 })
    const vs = await vouchersOf(companyId)
    expect(vs.find((v) => v.id === before.voucherId)!.status).toBe('cancelled')
    const after = (await postingsOf(companyId)).find((p) => p.transactionId === T.pay)!
    const fresh = vs.find((v) => v.id === after.voucherId)!
    expect(fresh.status).toBe('active')
    expect(Number(fresh.totalDebitPaise)).toBe(55_000)
  })

  it('an approved Review entry is posted; a rejected one has its voucher cancelled', async () => {
    await setTxn(T.waiting, { reviewState: 'approved' })
    await setTxn(T.sale, { reviewState: 'rejected' })
    const saleVoucher = (await postingsOf(companyId)).find((p) => p.transactionId === T.sale)!.voucherId
    const r = await syncClientToBooks(h.firmId, clientId)
    expect(r).toMatchObject({ posted: 1, cancelled: 1 })
    const ps = await postingsOf(companyId)
    expect(ps.find((p) => p.transactionId === T.sale)).toBeUndefined()
    expect(ps.find((p) => p.transactionId === T.waiting)?.status).toBe('posted')
    expect((await vouchersOf(companyId)).find((v) => v.id === saleVoucher)!.status).toBe('cancelled')
  })

  it('a voucher the import refuses is kept as failed with the reason, and nothing is posted', async () => {
    const old = await entry(clientId, { direction: 'outflow', amountPaise: 7_000, payeeName: 'Old Vendor', txnAt: new Date('2025-06-01T06:00:00Z') })
    const r = await syncClientToBooks(h.firmId, clientId)
    expect(r).toMatchObject({ posted: 0, failed: 1 })
    const p = (await postingsOf(companyId)).find((x) => x.transactionId === old)!
    expect(p.status).toBe('failed')
    expect(p.voucherId).toBeNull()
    expect(p.error).toMatch(/Books begin/)
    await setTxn(old, { updatedAt: new Date(Date.now() - 5 * 60_000) })
    expect(await clientsNeedingBooksSync(h.firmId), 'failed ones are tried again').toContain(clientId)
  })

  it('the per-client switch stops it', async () => {
    await withFirm(h.firmId, (tx) => tx.update(clients).set({ booksAutoPost: false }).where(eq(clients.id, clientId)), { userId: h.owner.userId })
    await entry(clientId, { direction: 'outflow', amountPaise: 1_000, payeeName: 'Tea Shop' })
    expect(await syncClientToBooks(h.firmId, clientId)).toMatchObject({ state: 'off', posted: 0 })
    expect(await clientsNeedingBooksSync(h.firmId)).not.toContain(clientId)
  })
})

describe('Ledger → Books with a company that already has the voucher', () => {
  it('links the entry to the voucher imported earlier instead of posting it again', async () => {
    const clientId = (await h.client(uid('Linked'))).id
    const name = uid('Books')
    const co = await h.api('/api/data-entry/companies', { method: 'POST', body: { name, books_begin_from: '2026-04-01', client_id: clientId } })
    expect(co.status, JSON.stringify(co.body)).toBe(201)
    const companyId = co.body.data.id as string
    await withFirm(h.firmId, (tx) => tx.update(deCompanies).set({ space: 'auditos' }).where(eq(deCompanies.id, companyId)), { userId: h.owner.userId })
    const t = await entry(clientId, { direction: 'outflow', amountPaise: 25_000, payeeName: 'Ravi', utr: '598765432101' })

    // First by hand ("Copy to Books" → import), then the sync.
    const first = await syncClientToBooks(h.firmId, clientId)
    expect(first.posted).toBe(1)
    await withFirm(h.firmId, (tx) => tx.delete(deCapturePostings).where(eq(deCapturePostings.transactionId, t)), { userId: h.owner.userId })
    const again = await syncClientToBooks(h.firmId, clientId)
    expect(again).toMatchObject({ posted: 0, linked: 1 })
    const active = (await vouchersOf(companyId)).filter((v) => v.status === 'active')
    expect(active).toHaveLength(1)
    const [p] = await postingsOf(companyId)
    expect(p!.voucherId).toBe(active[0]!.id)
  })
})

describe('Ledger → Books never cancels a person\'s voucher', () => {
  it('a voucher a person made (or edited) stays when its entry is edited or rejected; the posting says why', async () => {
    const clientId = (await h.client(uid('Manual'))).id
    const co = await h.api('/api/data-entry/companies', { method: 'POST', body: { name: uid('Books'), books_begin_from: '2026-04-01', client_id: clientId } })
    expect(co.status, JSON.stringify(co.body)).toBe(201)
    const companyId = co.body.data.id as string
    await withFirm(h.firmId, (tx) => tx.update(deCompanies).set({ space: 'auditos' }).where(eq(deCompanies.id, companyId)), { userId: h.owner.userId })
    const t = await entry(clientId, { direction: 'outflow', amountPaise: 12_000, payeeName: 'Kannan', utr: '598765432199' })
    expect((await syncClientToBooks(h.firmId, clientId)).posted).toBe(1)
    const [p] = await postingsOf(companyId)
    // A person edits that voucher in Books (version goes up).
    await withFirm(h.firmId, (tx) => tx.update(deVouchers).set({ version: 2 }).where(eq(deVouchers.id, p!.voucherId!)), { userId: h.owner.userId })

    await setTxn(t, { amountPaise: 13_000 })
    const edited = await syncClientToBooks(h.firmId, clientId)
    expect(edited).toMatchObject({ posted: 0, cancelled: 0, failed: 1 })
    expect((await vouchersOf(companyId)).filter((v) => v.status === 'active')).toHaveLength(1)
    expect((await postingsOf(companyId))[0]!.error).toContain(PROTECTED_VOUCHER)

    await setTxn(t, { reviewState: 'rejected' })
    const rejected = await syncClientToBooks(h.firmId, clientId)
    expect(rejected.cancelled).toBe(0)
    expect((await vouchersOf(companyId)).find((v) => v.id === p!.voucherId)!.status).toBe('active')
  })
})

describe('Ledger → Books for a bank → cash transfer', () => {
  it('posts one Contra for both sides', async () => {
    const clientId = (await h.client(uid('Contra'))).id
    const transferId = randomUUID()
    const out = await entry(clientId, { direction: 'outflow', amountPaise: 10_000, transferId })
    const inn = await entry(clientId, { direction: 'inflow', amountPaise: 10_000, transferId, payMode: 'cash' })
    const r = await syncClientToBooks(h.firmId, clientId)
    expect(r).toMatchObject({ posted: 1, failed: 0 })
    const [co] = await companyOf(clientId)
    const ps = await postingsOf(co!.id)
    expect(ps.map((p) => p.transactionId).sort()).toEqual([out, inn].sort())
    expect(new Set(ps.map((p) => p.voucherId)).size).toBe(1)
    const [v] = await vouchersOf(co!.id)
    expect(v!.voucherTypeCode).toBe('contra')
    expect(await syncClientToBooks(h.firmId, clientId)).toMatchObject({ posted: 0, cancelled: 0 })
  })
})

describe('Ledger → Books for sale and purchase bills', () => {
  it('a sale bill → Sales voucher (customer Dr, Sales + CGST + SGST Cr); a purchase bill → Purchase voucher with IGST', async () => {
    const clientId = (await h.client(uid('Bills'))).id
    const sale = await entry(clientId, {
      source: 'bill', direction: 'inflow', amountPaise: 1_180_000, partyName: 'Kumar Yarns', billNo: 'INV-1001', billKind: 'sale',
      billTax: { partyGstin: '33AAKFK7731M1Z2', taxablePaise: 1_000_000, cgstPaise: 90_000, sgstPaise: 90_000, igstPaise: null },
    })
    const purchase = await entry(clientId, {
      source: 'bill', direction: 'outflow', amountPaise: 1_680_000, partyName: 'Raj Packaging Industries', billNo: 'RPI/26-27/889', billKind: 'purchase',
      billTax: { partyGstin: '07AAGFR6604N1ZB', taxablePaise: 1_500_000, cgstPaise: null, sgstPaise: null, igstPaise: 180_000 },
    })
    const rounded = await entry(clientId, {
      source: 'bill', direction: 'inflow', amountPaise: 890_000, partyName: 'Selvi Garments', billNo: 'INV-1003', billKind: 'sale',
      billTax: { partyGstin: null, taxablePaise: 847_675, cgstPaise: 21_192, sgstPaise: 21_192, igstPaise: null },
    })
    const r = await syncClientToBooks(h.firmId, clientId)
    expect(r).toMatchObject({ posted: 3, failed: 0 })
    const [co] = await companyOf(clientId)
    const ps = await postingsOf(co!.id)
    const lines = async (txId: string) => {
      const vId = ps.find((p) => p.transactionId === txId)!.voucherId!
      const v = await h.prisma.bookkeepingVoucher.findFirstOrThrow({ where: { id: vId } })
      const es = await h.prisma.bookkeepingVoucherEntry.findMany({ where: { voucherId: vId } })
      const ls = await h.prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co!.id } })
      const name = new Map(ls.map((l) => [l.id, l.name]))
      return { type: v.voucherTypeCode, ref: v.referenceNumber, lines: es.map((e) => `${e.entryType} ${name.get(e.ledgerId)} ${Number(e.amountPaise)}`).sort() }
    }
    expect(await lines(sale)).toEqual({ type: 'sales', ref: 'INV-1001', lines: ['cr Output CGST 90000', 'cr Output SGST 90000', 'cr Sales 1000000', 'dr Kumar Yarns 1180000'] })
    expect(await lines(purchase)).toEqual({ type: 'purchase', ref: 'RPI/26-27/889', lines: ['cr Raj Packaging Industries 1680000', 'dr Input IGST 180000', 'dr Purchases 1500000'] })
    // Taxable + GST (8,900.59) is 0.59 more than the printed total: the round-off is booked, the total stays as printed.
    expect((await lines(rounded)).lines).toEqual(['cr Output CGST 21192', 'cr Output SGST 21192', 'cr Sales 847675', 'dr Round Off 59', 'dr Selvi Garments 890000'])
  })
})

describe('deleting a photo', () => {
  it('cancels the Books voucher of its entry and drops the posting', async () => {
    const clientId = (await h.client(uid('Del'))).id
    const t = await entry(clientId, { direction: 'outflow', amountPaise: 750_000, payeeName: 'Senthil Murugesan' })
    expect(await syncClientToBooks(h.firmId, clientId)).toMatchObject({ posted: 1 })
    const [co] = await companyOf(clientId)
    const voucherId = (await postingsOf(co!.id))[0]!.voucherId!
    expect(await removeEntriesFromBooks(h.firmId, [t], 'Photo deleted')).toBe(1)
    expect((await vouchersOf(co!.id)).find((v) => v.id === voucherId)!.status).toBe('cancelled')
    expect(await postingsOf(co!.id)).toHaveLength(0)
    expect(await removeEntriesFromBooks(h.firmId, [t], 'again')).toBe(0) // nothing left to cancel
  })
})

describe('Ledger → Books: the bank ledger opens with the bank statement\'s opening balance', () => {
  const statement = (clientId: string, bankAccountId: string, start: string, openingPaise: number) =>
    withFirm(h.firmId, (tx) => tx.insert(bankStatements).values({
      firmId: h.firmId, clientId, bankAccountId, bankName: 'City Union Bank', fileKey: `${h.firmId}/test/${randomUUID()}.pdf`,
      periodStart: new Date(`${start}T00:00:00+05:30`), parseStatus: 'parsed', openingBalancePaise: openingPaise,
    }), { userId: h.owner.userId })
  const bankLedger = async (companyId: string) => {
    const ls = await h.prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, deletedAt: null } })
    return ls.find((l) => /City Union Bank/.test(l.name))!
  }

  it('sets it, follows an earlier statement, and keeps a figure a person typed', async () => {
    const clientId = (await h.client(uid('Opening'))).id
    const [acct] = await withFirm(h.firmId, (tx) => tx.insert(bankAccounts).values({ firmId: h.firmId, clientId, bankName: 'City Union Bank', last4: '6509' }).returning(), { userId: h.owner.userId })
    await statement(clientId, acct!.id, '2026-11-01', 10_000_000) // ₹1,00,000
    await entry(clientId, { direction: 'outflow', amountPaise: 50_000, payeeName: 'Kumar Traders', accountId: acct!.id, source: 'statement' })

    await syncClientToBooks(h.firmId, clientId)
    const [co] = await companyOf(clientId)
    let l = await bankLedger(co!.id)
    expect(Number(l.openingBalancePaise)).toBe(10_000_000)
    expect(l.openingBalanceType).toBe('dr')

    // An earlier month's statement arrives later: its opening is the true start.
    await statement(clientId, acct!.id, '2026-10-01', -2_500_000) // overdrawn ₹25,000
    await syncClientToBooks(h.firmId, clientId)
    l = await bankLedger(co!.id)
    expect(Number(l.openingBalancePaise)).toBe(2_500_000)
    expect(l.openingBalanceType).toBe('cr')

    // A person sets the opening by hand: a later sync leaves it alone.
    await h.prisma.bookkeepingLedger.update({ where: { id: l.id }, data: { openingBalancePaise: 700_000, openingBalanceType: 'dr' } })
    await statement(clientId, acct!.id, '2026-09-01', 4_000_000)
    await syncClientToBooks(h.firmId, clientId)
    l = await bankLedger(co!.id)
    expect(Number(l.openingBalancePaise)).toBe(700_000)
  })
})

describe('Ledger → Books: one bank account, one bank ledger', () => {
  it("a statement's account posts to the opening sheet's bank ledger with the same last 4 digits: no second ledger, no second opening", async () => {
    const clientId = (await h.client(uid('OneBank'))).id
    // The books exist and the opening sheet made the bank ledger under its own name.
    await entry(clientId, { direction: 'outflow', amountPaise: 10_000, payeeName: 'Tea Stall' })
    await syncClientToBooks(h.firmId, clientId)
    const [co] = await companyOf(clientId)
    const bankGroup = await h.prisma.bookkeepingGroup.findFirst({ where: { tallyCompanyId: co!.id, name: 'Bank Accounts', deletedAt: null } })
    await h.prisma.bookkeepingLedger.create({ data: { firmId: h.firmId, tallyCompanyId: co!.id, name: 'Indian Bank A/c XXXXXXXX7731', groupId: bankGroup!.id, openingBalancePaise: 41_235_000, openingBalanceType: 'dr' } })
    // Then the statement: its account is labelled differently, and it prints the same opening.
    const [acct] = await withFirm(h.firmId, (tx) => tx.insert(bankAccounts).values({ firmId: h.firmId, clientId, bankName: 'Indian Bank (Main)', last4: '7731' }).returning(), { userId: h.owner.userId })
    await withFirm(h.firmId, (tx) => tx.insert(bankStatements).values({
      firmId: h.firmId, clientId, bankAccountId: acct!.id, bankName: 'Indian Bank', fileKey: `${h.firmId}/test/${randomUUID()}.pdf`,
      periodStart: new Date('2026-10-01T00:00:00+05:30'), parseStatus: 'parsed', openingBalancePaise: 41_235_000,
    }), { userId: h.owner.userId })
    await entry(clientId, { direction: 'outflow', amountPaise: 50_000, payeeName: 'Kumar Traders', accountId: acct!.id, source: 'statement' })
    await syncClientToBooks(h.firmId, clientId)

    const banks = (await h.prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: co!.id, groupId: bankGroup!.id, deletedAt: null } }))
    expect(banks.filter((b) => /Indian/.test(b.name)).map((b) => [b.name, Number(b.openingBalancePaise)])).toEqual([['Indian Bank A/c XXXXXXXX7731', 41_235_000]])
    const tb = await inBooks(h.firmId, () => trialBalance(co!.id, {}))
    expect(tb.totals.balanced).toBe(false) // only the bank opening is in: the rest of the opening sheet is not (the point is it counts once)
    expect(tb.totals.differencePaise).toBe(41_235_000)
  })

  it('an unmatched bank line has no voucher: one made before is taken out, and it is booked once a person says what it was', async () => {
    const clientId = (await h.client(uid('Line'))).id
    const [acct] = await withFirm(h.firmId, (tx) => tx.insert(bankAccounts).values({ firmId: h.firmId, clientId, bankName: 'City Union Bank', last4: '6512' }).returning(), { userId: h.owner.userId })
    const old = new Date(Date.now() - 5 * 60_000)
    const line = (narration: string) => entry(clientId, { direction: 'outflow', amountPaise: 11_800, narration, accountId: acct!.id, source: 'statement', payeeName: null, reviewedBy: 'u' })
    const ids = [await line('SMS CHARGES'), await line('ATM WDL 4412'), await line('UPI/KUMAR')]
    await syncClientToBooks(h.firmId, clientId)
    const [co] = await companyOf(clientId)
    expect(await postingsOf(co!.id)).toHaveLength(3)

    // As the software made them, with nobody's word on them: the sweep sees them, and their vouchers go.
    for (const id of ids) await setTxn(id, { reviewedBy: null, updatedAt: old })
    expect(await clientsNeedingBooksSync(h.firmId)).toContain(clientId)
    expect(await syncClientToBooks(h.firmId, clientId)).toMatchObject({ cancelled: 3, posted: 0, failed: 0 })
    expect((await vouchersOf(co!.id)).filter((v) => v.status === 'active')).toHaveLength(0)
    expect(await clientsNeedingBooksSync(h.firmId), 'waiting is not work left to do').not.toContain(clientId)

    // Approved by a person: booked; the others still wait.
    await setTxn(ids[0]!, { reviewedBy: h.owner.userId, updatedAt: old })
    expect(await clientsNeedingBooksSync(h.firmId)).toContain(clientId)
    expect(await syncClientToBooks(h.firmId, clientId)).toMatchObject({ posted: 1, failed: 0 })
  })

  it('picks the one bank ledger with those last 4 digits, else the account\'s own name', () => {
    const books = new Map([
      ['indian bank a/c xxxxxxxx7731', { name: 'Indian Bank A/c XXXXXXXX7731', under: 'Bank Accounts' }],
      ['sbi 1111', { name: 'SBI 1111', under: 'Bank Accounts' }],
      ['hdfc 1111', { name: 'HDFC 1111', under: 'Bank Accounts' }],
      ['rent 7731', { name: 'Rent 7731', under: 'Indirect Expenses' }],
    ])
    expect(bankLedgerFor('Indian Bank (Main) XX7731', books)).toBe('Indian Bank A/c XXXXXXXX7731')
    expect(bankLedgerFor('Axis Bank 1111', books)).toBe('Axis Bank 1111') // two candidates: never guessed
    expect(bankLedgerFor('SBI 1111', books)).toBe('SBI 1111')
    expect(bankLedgerFor('Cash', books)).toBe('Cash')
  })
})

describe('an inferred value is never posted as verified', () => {
  it('a payment dated only by the WhatsApp message time waits until a person confirms it', async () => {
    const clientId = (await h.client(uid('Inferred'))).id
    const t = await entry(clientId, { direction: 'outflow', amountPaise: 45_000, payeeName: 'Ravi', utr: '598765432777', valueSources: { amount: 'printed', date: 'message_time' } })
    expect((await syncClientToBooks(h.firmId, clientId)).posted).toBe(0)
    // Not left out silently: it goes back to Clarification with the reason.
    const [held] = await withFirm(h.firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, t)))
    expect(held!.reviewState).toBe('needs_review')
    expect(held!.validationFlags).toContain('DATE_FROM_MESSAGE')
    await setTxn(t, { reviewState: 'approved', reviewedBy: h.owner.userId })
    expect((await syncClientToBooks(h.firmId, clientId)).posted).toBe(1)
  })
})
