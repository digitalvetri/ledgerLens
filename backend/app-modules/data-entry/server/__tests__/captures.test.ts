import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { and, bankAccounts, captures, deCapturePostings, eq, transactionEdits, transactions, withFirm } from '@ledgerlens/db'
import { startHarness, uid, type ApiResult, type Harness, type Member } from './harness'
import { inReviewQueue } from '../../../review/server/review-filter'

/**
 * Screenshots → Data entry (routes.captures.ts, a LedgerLens addition).
 *
 * What LedgerLens read from a client's screenshots, bills and WhatsApp messages is listed for the company linked to
 * that client, and becomes a voucher only when a person posts it — then it is Done, cannot be entered twice, and the
 * books move exactly as for a typed voucher. Skip / undo skip, duplicate UTR hint, ledger suggestion, a cancelled
 * voucher sending it back to Waiting, roles, and all-or-nothing posting.
 */
let h: Harness
let staff: Member
let viewer: Member
let clientId = ''
let otherClientId = ''
let companyId = ''
const L: Record<string, string> = {}
const T: Record<string, string> = {}
const C = () => `/api/data-entry/companies/${companyId}`

async function api(path: string, as: Member, opts: { method?: string; body?: unknown } = {}): Promise<ApiResult> {
  const r = await h.api(path, { ...opts, as })
  return { status: r.status, body: r.body && typeof r.body === 'object' && 'data' in r.body ? r.body.data : r.body }
}

/** A capture (the WhatsApp message / upload) and what was read from it, as the LedgerLens pipeline stores them. */
async function read(client: string, t: Partial<typeof transactions.$inferInsert> & { kind?: 'image' | 'text' | 'document'; text?: string }) {
  const { kind = 'image', text, ...txn } = t
  return withFirm(h.firmId, async (tx) => {
    const [c] = await tx.insert(captures).values({
      firmId: h.firmId, clientId: client, waMessageId: `test-${randomUUID()}`, messageTs: new Date('2026-11-12T06:00:00Z'),
      kind, textBody: text ?? null, imageKey: kind === 'image' ? `${h.firmId}/test/${randomUUID()}.webp` : null,
      mime: kind === 'image' ? 'image/webp' : null, status: 'extracted',
    }).returning({ id: captures.id })
    const [r] = await tx.insert(transactions).values({
      firmId: h.firmId, clientId: client, captureId: c!.id, shortId: randomUUID().slice(0, 8), reviewState: 'approved',
      txnStatus: 'success', txnAt: new Date('2026-11-12T06:00:00Z'), ...txn,
    }).returning({ id: transactions.id })
    return r!.id
  }, { userId: h.owner.userId })
}

async function ledger(name: string, groupName: string) {
  const g = await h.prisma.bookkeepingGroup.findFirstOrThrow({ where: { tallyCompanyId: companyId, name: groupName } })
  const r = await api(`${C()}/ledgers`, h.owner, { method: 'POST', body: { name, group_id: g.id } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.id as string
}

const list = async (status = 'waiting', as: Member = h.owner) => {
  const r = await api(`${C()}/captures?status=${status}`, as)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body as { linked: boolean; items: any[]; counts: Record<string, number> } // eslint-disable-line @typescript-eslint/no-explicit-any
}
const payment = (date: string, amount: number, expense: string, extra: Record<string, unknown> = {}) => ({
  voucher_type_code: 'payment', date, ...extra,
  entries: [
    { ledger_id: expense, entry_type: 'dr', amount_paise: amount },
    { ledger_id: L.bank, entry_type: 'cr', amount_paise: amount },
  ],
})
const postings = (txId: string) =>
  withFirm(h.firmId, (tx) => tx.select().from(deCapturePostings).where(and(eq(deCapturePostings.firmId, h.firmId), eq(deCapturePostings.transactionId, txId))), { userId: h.owner.userId })

beforeAll(async () => {
  h = await startHarness()
  staff = await h.member('staff')
  viewer = await h.member('viewer')
  clientId = (await h.client(uid('Lens'))).id
  otherClientId = (await h.client(uid('Other'))).id
  const co = await api('/api/data-entry/companies', h.owner, { method: 'POST', body: { name: uid('Books'), state: 'Tamil Nadu', books_begin_from: '2026-04-01', client_id: clientId } })
  expect(co.status, JSON.stringify(co.body)).toBe(201)
  companyId = co.body.id
  L.bank = await ledger('HDFC Bank', 'Bank Accounts')
  L.rent = await ledger('Shop Rent', 'Indirect Expenses')
  L.customer = await ledger('Annai Stores', 'Sundry Debtors')
  L.supplier = await ledger('Velan Suppliers', 'Sundry Creditors')

  T.ramesh = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 250000, payeeName: 'Ramesh Kumar', partyName: 'Ramesh Kumar', utr: '431298765012', provider: 'gpay', payMode: 'upi' })
  T.annai = await read(clientId, { source: 'text', kind: 'text', text: 'recd 18000 from annai stores', direction: 'inflow', amountPaise: 1800000, partyName: 'Annai Stores', payMode: 'bank_transfer', txnAt: new Date('2026-11-13T06:00:00Z') })
  T.bill = await read(clientId, { source: 'bill', kind: 'document', direction: 'outflow', amountPaise: 590000, partyName: 'Velan Suppliers', billNo: '221', payMode: 'unknown', txnAt: new Date('2026-11-14T06:00:00Z') })
  // Never listed: a failed payment, a rejected read, a typed-in (manual) entry, another client's screenshot.
  T.failed = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 1000, txnStatus: 'failed', partyName: 'X' })
  T.rejected = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 1000, reviewState: 'rejected', partyName: 'Y' })
  T.manual = await read(clientId, { source: 'manual', direction: 'inflow', amountPaise: 1000, partyName: 'Z' })
  T.other = await read(otherClientId, { source: 'screenshot', direction: 'outflow', amountPaise: 1000, partyName: 'W' })
})

describe('listing what the client sent', () => {
  it('shows only this client\'s readable screenshots, bills and messages, each with the voucher it would become', async () => {
    const w = await list()
    expect(w.linked).toBe(true)
    expect(w.counts).toEqual({ waiting: 3, done: 0, skipped: 0, in_review: 0 })
    const byId = Object.fromEntries(w.items.map((i) => [i.id, i]))
    expect(Object.keys(byId).sort()).toEqual([T.ramesh, T.annai, T.bill].sort())
    expect(byId[T.ramesh].prefill).toMatchObject({ voucher_type_code: 'payment', reference_number: '431298765012', cash: false })
    expect(byId[T.ramesh].prefill.narration).toBe('Paid to Ramesh Kumar (GPay) UTR 431298765012')
    expect(byId[T.ramesh].date).toBe('2026-11-12')
    expect(byId[T.ramesh].file.url).toMatch(/^\/api\/captures\/.+\/image$/)
    expect(byId[T.annai].prefill.voucher_type_code).toBe('receipt')
    expect(byId[T.annai].message).toBe('recd 18000 from annai stores')
    expect(byId[T.bill].prefill).toMatchObject({ voucher_type_code: 'purchase', reference_number: '221' })
  })

  it('a company not linked to a client has nothing to show', async () => {
    const co = await api('/api/data-entry/companies', h.owner, { method: 'POST', body: { name: uid('Unlinked'), books_begin_from: '2026-04-01' } })
    const r = await api(`/api/data-entry/companies/${co.body.id}/captures`, h.owner)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ linked: false, items: [] })
  })

  it('a capture of another client cannot be opened through this company', async () => {
    expect((await api(`${C()}/captures/${T.other}`, h.owner)).status).toBe(404)
    expect((await api(`${C()}/captures/${T.other}/post`, h.owner, { method: 'POST', body: payment('2026-11-12', 1000, L.rent) })).status).toBe(404)
  })
})

describe('making a voucher from a screenshot', () => {
  let voucherId = ''

  it('a Viewer can look but not post', async () => {
    expect((await list('waiting', viewer)).counts.waiting).toBe(3)
    const r = await api(`${C()}/captures/${T.ramesh}/post`, viewer, { method: 'POST', body: payment('2026-11-12', 250000, L.rent) })
    expect(r.status).toBe(403)
    expect(await postings(T.ramesh)).toHaveLength(0)
  })

  it('an unbalanced voucher is refused and the screenshot stays Waiting (both or neither)', async () => {
    const bad = { voucher_type_code: 'payment', date: '2026-11-12', entries: [
      { ledger_id: L.rent, entry_type: 'dr', amount_paise: 250000 },
      { ledger_id: L.bank, entry_type: 'cr', amount_paise: 240000 },
    ] }
    const r = await api(`${C()}/captures/${T.ramesh}/post`, staff, { method: 'POST', body: bad })
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect(r.status).toBeLessThan(500)
    expect(await postings(T.ramesh)).toHaveLength(0)
    expect((await list()).counts.waiting).toBe(3)
  })

  it('Staff posts it: a normal voucher, the screenshot is Done, and the books move', async () => {
    const r = await api(`${C()}/captures/${T.ramesh}/post`, staff, {
      method: 'POST', body: payment('2026-11-12', 250000, L.rent, { reference_number: '431298765012', narration: 'Paid to Ramesh Kumar (GPay) UTR 431298765012' }),
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    voucherId = r.body.voucher.id
    expect(r.body.voucher).toMatchObject({ voucher_type_code: 'payment', date: '2026-11-12', grand_total_paise: 250000 })

    const w = await list()
    expect(w.counts).toEqual({ waiting: 2, done: 1, skipped: 0, in_review: 0 })
    const done = (await list('done')).items[0]
    expect(done).toMatchObject({ id: T.ramesh, state: 'done', voucher: { id: voucherId } })

    // The books: the voucher is in the register, rent is ₹2,500 Dr, the bank ₹2,500 Cr, the trial balance balances.
    const vs = await api(`${C()}/vouchers?from=2026-04-01&to=2027-03-31`, h.owner)
    expect(vs.body.items.map((v: { id: string }) => v.id)).toContain(voucherId)
    const tb = await api(`${C()}/reports/trial-balance?from=2026-04-01&to=2027-03-31`, h.owner)
    expect(tb.body.totals.balanced).toBe(true)
    const row = (id: string) => tb.body.rows.find((x: { ledgerId: string }) => x.ledgerId === id)
    expect(row(L.rent)).toMatchObject({ debitPaise: 250000, creditPaise: 0 })
    expect(row(L.bank)).toMatchObject({ debitPaise: 0, creditPaise: 250000 })

    // The voucher knows where it came from; the posting remembers the ledger chosen for this payee.
    const from = await api(`${C()}/vouchers/${voucherId}/capture`, h.owner)
    expect(from.body).toMatchObject({ id: T.ramesh, state: 'done' })
    const [p] = await postings(T.ramesh)
    expect(p).toMatchObject({ status: 'posted', voucherId, ledgerId: L.rent, counterparty: 'Ramesh Kumar', createdByUserId: staff.userId })
  })

  it('cannot be entered twice', async () => {
    const r = await api(`${C()}/captures/${T.ramesh}/post`, h.owner, { method: 'POST', body: payment('2026-11-12', 250000, L.rent) })
    expect(r.status).toBe(409)
    expect(r.body?.error?.code ?? r.body?.code).toBe('already_posted')
    const vs = await api(`${C()}/vouchers?from=2026-04-01&to=2027-03-31&type_codes=payment`, h.owner)
    expect(vs.body.items.filter((v: { status: string }) => v.status !== 'cancelled')).toHaveLength(1)
    // Nor skipped while it is in the books.
    expect((await api(`${C()}/captures/${T.ramesh}/skip`, h.owner, { method: 'POST' })).status).toBe(409)
  })

  it('the next payment to the same payee is not filled from the last voucher (no learning); a payment already typed in by hand is flagged', async () => {
    T.ramesh2 = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 250000, partyName: 'ramesh kumar', utr: '431298765099', provider: 'gpay', payMode: 'upi', txnAt: new Date('2026-12-12T06:00:00Z') })
    // LedgerLens never stores the same UTR twice for a firm, so the duplicate to catch here is a payment someone
    // already typed in (Vouchers → New voucher) with the UTR as its reference, before the screenshot was entered.
    T.resent = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 99000, partyName: 'Kumar Yarns', utr: '431298765055', provider: 'phonepe', payMode: 'upi' })
    const typed = await api(`${C()}/vouchers`, h.owner, { method: 'POST', body: payment('2026-11-12', 99000, L.rent, { reference_number: '431298765055' }) })
    expect(typed.status, JSON.stringify(typed.body)).toBe(201)
    const w = await list()
    const two = w.items.find((i) => i.id === T.ramesh2)
    expect(two.prefill).toMatchObject({ ledger_id: null, ledger_source: null, new_ledger: { name: 'ramesh kumar' } })
    expect(two.duplicate_of).toBeNull()
    const again = w.items.find((i) => i.id === T.resent)
    expect(again.duplicate_of).toMatchObject({ id: typed.body.id })
  })

  it('cancelling the voucher sends the screenshot back to Waiting, and it can be posted again', async () => {
    expect((await api(`${C()}/vouchers/${voucherId}/cancel`, h.owner, { method: 'POST', body: { reason: 'wrong ledger' } })).status).toBe(200)
    const back = (await list()).items.find((i) => i.id === T.ramesh)
    expect(back).toMatchObject({ state: 'waiting', previous_voucher_cancelled: true })
    const r = await api(`${C()}/captures/${T.ramesh}/post`, staff, { method: 'POST', body: payment('2026-11-12', 250000, L.rent) })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.voucher.id).not.toBe(voucherId)
    const rows = await postings(T.ramesh)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.voucherId).toBe(r.body.voucher.id)
  })

  it('a receipt and a bill post the same way', async () => {
    const rec = await api(`${C()}/captures/${T.annai}/post`, staff, { method: 'POST', body: {
      voucher_type_code: 'receipt', date: '2026-11-13', entries: [
        { ledger_id: L.bank, entry_type: 'dr', amount_paise: 1800000 },
        { ledger_id: L.customer, entry_type: 'cr', amount_paise: 1800000 },
      ] } })
    expect(rec.status, JSON.stringify(rec.body)).toBe(201)
    expect((await postings(T.annai))[0]).toMatchObject({ ledgerId: L.customer })
    const purchases = (await h.prisma.bookkeepingLedger.findFirstOrThrow({ where: { tallyCompanyId: companyId, name: 'Purchases' } })).id
    const bill = await api(`${C()}/captures/${T.bill}/post`, staff, { method: 'POST', body: {
      voucher_type_code: 'purchase', date: '2026-11-14', reference_number: '221', party_ledger_id: L.supplier, entries: [
        { ledger_id: purchases, entry_type: 'dr', amount_paise: 590000 },
        { ledger_id: L.supplier, entry_type: 'cr', amount_paise: 590000, is_party_ledger: true },
      ] } })
    expect(bill.status, JSON.stringify(bill.body)).toBe(201)
    expect((await postings(T.bill))[0]).toMatchObject({ ledgerId: L.supplier })
    const tb = await api(`${C()}/reports/trial-balance?from=2026-04-01&to=2027-03-31`, h.owner)
    expect(tb.body.totals.balanced).toBe(true)
  })
})

describe('skipping', () => {
  it('Skip moves it out of Waiting; Undo skip brings it back; a Viewer can do neither', async () => {
    expect((await api(`${C()}/captures/${T.resent}/skip`, viewer, { method: 'POST' })).status).toBe(403)
    const s = await api(`${C()}/captures/${T.resent}/skip`, staff, { method: 'POST' })
    expect(s.status, JSON.stringify(s.body)).toBe(200)
    expect((await list('skipped')).items.map((i) => i.id)).toEqual([T.resent])
    expect((await list()).items.map((i) => i.id)).not.toContain(T.resent)
    const u = await api(`${C()}/captures/${T.resent}/unskip`, staff, { method: 'POST' })
    expect(u.status).toBe(200)
    expect((await list()).items.map((i) => i.id)).toContain(T.resent)
    expect(await postings(T.resent)).toHaveLength(0)
    expect((await api(`${C()}/captures/${T.resent}/unskip`, staff, { method: 'POST' })).status).toBe(409)
  })
})

describe('the voucher form fills the ledgers by itself', () => {
  const X: Record<string, string> = {}
  const get = async (id: string) => (await api(`${C()}/captures/${id}`, h.owner)).body
  const sbi = (last4: string) => withFirm(h.firmId, async (tx) => {
    const [a] = await tx.insert(bankAccounts).values({ firmId: h.firmId, clientId, bankName: 'SBI', last4 }).returning({ id: bankAccounts.id })
    return a!.id
  }, { userId: h.owner.userId })

  beforeAll(async () => {
    const g = await h.prisma.bookkeepingGroup.findFirstOrThrow({ where: { tallyCompanyId: companyId, name: 'Bank Accounts' } })
    const r = await api(`${C()}/ledgers`, h.owner, { method: 'POST', body: { name: 'SBI Current A/c', group_id: g.id, bank_account_number: '3901 2345 1234' } })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    L.sbi = r.body.id
    X.msVelan = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 120000, partyName: 'M/s. VELAN  SUPPLIERS', payMode: 'upi', utr: '500000000001', accountId: await sbi('1234') })
    X.murugan = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 275000, partyName: 'Murugan Traders', payMode: 'upi', utr: '500000000002', accountId: await sbi('9876') })
    X.murugan2 = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 50000, partyName: 'murugan traders', payMode: 'upi', utr: '500000000003' })
    X.payer = await read(clientId, { source: 'screenshot', direction: 'inflow', amountPaise: 90000, partyName: 'Selvi Textiles', payMode: 'upi', utr: '500000000004' })
  })

  it('a ledger with the same name is picked (case, spaces, dots and "M/s" ignored), and the bank by its account number', async () => {
    const v = await get(X.msVelan)
    expect(v.prefill).toMatchObject({ ledger_id: L.supplier, ledger_source: 'same_name', new_ledger: null })
    expect(v.prefill.bank).toEqual({ name: 'SBI', last4: '1234', ledger_id: L.sbi, ledger_name: 'SBI Current A/c' })
  })

  it('no ledger for the name: a new one is proposed — creditor for money paid, debtor for money received', async () => {
    const m = await get(X.murugan)
    expect(m.prefill).toMatchObject({ ledger_id: null, ledger_source: null, new_ledger: { name: 'Murugan Traders', group: 'Sundry Creditors' } })
    expect(m.prefill.bank).toMatchObject({ name: 'SBI', last4: '9876', ledger_id: null }) // no bank ledger ends in 9876
    expect((await get(X.payer)).prefill.new_ledger).toEqual({ name: 'Selvi Textiles', group: 'Sundry Debtors' })
  })

  it('the new ledger is made only with the voucher: a refused voucher leaves no ledger behind', async () => {
    const newLedger = { name: 'Murugan Traders', group: 'Sundry Creditors' }
    const count = () => h.prisma.bookkeepingLedger.count({ where: { tallyCompanyId: companyId, name: 'Murugan Traders' } })
    const unbalanced = { voucher_type_code: 'payment', date: '2026-11-12', new_ledger: newLedger, entries: [
      { ledger_id: 'new', entry_type: 'dr', amount_paise: 275000 }, { ledger_id: L.bank, entry_type: 'cr', amount_paise: 1 }] }
    expect((await api(`${C()}/captures/${X.murugan}/post`, staff, { method: 'POST', body: unbalanced })).status).toBe(422)
    expect(await count()).toBe(0)
    const noLedger = { ...payment('2026-11-12', 275000, 'new') }
    expect((await api(`${C()}/captures/${X.murugan}/post`, staff, { method: 'POST', body: noLedger })).status).toBe(400)
    const r = await api(`${C()}/captures/${X.murugan}/post`, staff, { method: 'POST', body: { ...payment('2026-11-12', 275000, 'new'), new_ledger: newLedger } })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    const made = await h.prisma.bookkeepingLedger.findFirstOrThrow({ where: { tallyCompanyId: companyId, name: 'Murugan Traders' } })
    const group = await h.prisma.bookkeepingGroup.findFirstOrThrow({ where: { id: made.groupId } })
    expect(group.name).toBe('Sundry Creditors')
    expect(r.body.voucher.entries.find((e: { entry_type: string }) => e.entry_type === 'dr').ledger_id).toBe(made.id)
    // Next time the same payee comes, the ledger of that name is already there.
    expect((await get(X.murugan2)).prefill).toMatchObject({ ledger_id: made.id, ledger_source: 'same_name', new_ledger: null })
  })

  it('a Viewer cannot post, so cannot make a ledger either', async () => {
    const r = await api(`${C()}/captures/${X.payer}/post`, viewer, { method: 'POST', body: { voucher_type_code: 'receipt', date: '2026-11-12', new_ledger: { name: 'Selvi Textiles', group: 'Sundry Debtors' }, entries: [
      { ledger_id: L.bank, entry_type: 'dr', amount_paise: 90000 }, { ledger_id: 'new', entry_type: 'cr', amount_paise: 90000 }] } })
    expect(r.status).toBe(403)
    expect(await h.prisma.bookkeepingLedger.count({ where: { tallyCompanyId: companyId, name: 'Selvi Textiles' } })).toBe(0)
  })
})

describe('one set of party names: the Data entry ledger is the master', () => {
  const outside = (id: string) => withFirm(h.firmId, async (tx) => {
    const [t] = await tx.select({ partyName: transactions.partyName }).from(transactions).where(eq(transactions.id, id))
    const edits = await tx.select().from(transactionEdits).where(and(eq(transactionEdits.transactionId, id), eq(transactionEdits.field, 'partyName')))
    return { name: t!.partyName, edits: edits.map((e) => [e.oldValue, e.newValue]) }
  }, { userId: h.owner.userId })
  let fab = ''

  beforeAll(async () => {
    fab = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 33000, partyName: 'velan suppliers pvt', payMode: 'upi', utr: '500000000021' })
  })

  it('a screenshot posted to a party ledger shows that ledger\'s name outside; the name read stays in its history', async () => {
    const r = await api(`${C()}/captures/${fab}/post`, staff, { method: 'POST', body: payment('2026-11-12', 33000, L.supplier) })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(await outside(fab)).toEqual({ name: 'Velan Suppliers', edits: [['velan suppliers pvt', 'Velan Suppliers']] })
  })

  it('posted to an expense ledger, the outside name is left alone', async () => {
    const t = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 41000, partyName: 'Landlord Ravi', payMode: 'upi', utr: '500000000022' })
    expect((await api(`${C()}/captures/${t}/post`, staff, { method: 'POST', body: payment('2026-11-12', 41000, L.rent) })).status).toBe(201)
    expect(await outside(t)).toEqual({ name: 'Landlord Ravi', edits: [] })
  })

  it('renaming the party ledger renames the outside entries posted to it', async () => {
    const r = await api(`${C()}/ledgers/${L.supplier}`, h.owner, { method: 'PATCH', body: { name: 'Velan Suppliers Pvt Ltd' } })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect((await outside(fab)).name).toBe('Velan Suppliers Pvt Ltd')
    expect((await outside(fab)).edits).toContainEqual(['Velan Suppliers', 'Velan Suppliers Pvt Ltd'])
  })

  it('the outside party pick list offers only the party ledgers', async () => {
    const r = await api(`/api/data-entry/clients/${clientId}/party-names`, viewer)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.names).toEqual(expect.arrayContaining(['Annai Stores', 'Velan Suppliers Pvt Ltd', 'Murugan Traders']))
    expect(r.body.names).not.toEqual(expect.arrayContaining(['Shop Rent']))
    expect(r.body.names).not.toEqual(expect.arrayContaining(['HDFC Bank']))
    expect((await api(`/api/data-entry/clients/${otherClientId}/party-names`, viewer)).body.names).toEqual([])
  })
})

describe('only readings with an issue wait in Review; sure readings go straight to Data entry', () => {
  const inQueue = (id: string) =>
    withFirm(h.firmId, async (tx) => (await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.id, id), inReviewQueue()))).length > 0, { userId: h.owner.userId })
  const setState = (id: string, reviewState: 'approved' | 'auto_approved' | 'needs_review') =>
    withFirm(h.firmId, (tx) => tx.update(transactions).set({ reviewState }).where(eq(transactions.id, id)), { userId: h.owner.userId })

  it('a sure reading skips Review and posts; an unsure one waits in Review and cannot be posted until approved', async () => {
    const sure = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 77700, partyName: 'Sure Payee', reviewState: 'auto_approved' })
    const unsure = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 88800, partyName: 'Unsure Payee', reviewState: 'needs_review' })
    expect(await inQueue(sure)).toBe(false)
    expect(await inQueue(unsure)).toBe(true)
    const w = await list()
    expect(w.items.map((i) => i.id)).toContain(sure)
    expect(w.items.map((i) => i.id)).not.toContain(unsure)
    expect(w.counts.in_review).toBeGreaterThanOrEqual(1)
    expect((await api(`${C()}/captures/${sure}/post`, h.owner, { method: 'POST', body: payment('2026-11-12', 77700, L.rent) })).status).toBe(201)

    const r = await api(`${C()}/captures/${unsure}/post`, h.owner, { method: 'POST', body: payment('2026-11-12', 88800, L.rent) })
    expect(r.status, JSON.stringify(r.body)).toBe(409)
    expect(await postings(unsure)).toHaveLength(0)
    // Approved in Review: it leaves the queue, comes to Waiting, and posts.
    await setState(unsure, 'approved')
    expect(await inQueue(unsure)).toBe(false)
    expect((await list()).items.map((i) => i.id)).toContain(unsure)
    expect((await api(`${C()}/captures/${unsure}/post`, h.owner, { method: 'POST', body: payment('2026-11-12', 88800, L.rent) })).status).toBe(201)
  })

  it('a sure reading of a client without Data entry books stays out of Review, as before', async () => {
    const elsewhere = await read(otherClientId, { source: 'screenshot', direction: 'outflow', amountPaise: 1000, partyName: 'W2', reviewState: 'auto_approved' })
    expect(await inQueue(elsewhere)).toBe(false)
  })

  it('a sure reading already entered or skipped in Data entry is not asked for again', async () => {
    const done = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 99900, partyName: 'Old Payee', reviewState: 'auto_approved' })
    await setState(done, 'approved')
    expect((await api(`${C()}/captures/${done}/skip`, h.owner, { method: 'POST', body: {} })).status).toBe(200)
    await setState(done, 'auto_approved')
    expect(await inQueue(done)).toBe(false)
  })

  it('Back to Review: an approved one returns to Review, with its history; one with a voucher cannot', async () => {
    const back = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 12_500_00, partyName: 'Kumar Yarns' })
    expect((await api(`${C()}/captures/${back}/to-review`, viewer, { method: 'POST', body: {} })).status).toBe(403)
    const r = await api(`${C()}/captures/${back}/to-review`, staff, { method: 'POST', body: {} })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(await inQueue(back)).toBe(true)
    expect((await list()).items.map((i) => i.id)).not.toContain(back)
    const hist = await withFirm(h.firmId, (tx) => tx.select().from(transactionEdits).where(eq(transactionEdits.transactionId, back)), { userId: h.owner.userId })
    expect(hist.map((e) => [e.field, e.oldValue, e.newValue])).toContainEqual(['review_state', 'approved', 'needs_review'])
    expect((await api(`${C()}/captures/${T.ramesh}/to-review`, staff, { method: 'POST', body: {} })).status).toBe(409) // Done: voucher made
  })

})

describe('Party rules pick the ledger; Dr/Cr follows the voucher type; nothing is learned', () => {
  const get = async (id: string) => (await api(`${C()}/captures/${id}`, h.owner)).body
  const rule = async (text: string, ledgerId: string, direction: 'auto' | 'receipt' | 'payment') => {
    const r = await api(`${C()}/banking/categorize-rules`, h.owner, { method: 'POST', body: { match_pattern: text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), counter_ledger_id: ledgerId, direction } })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    return r.body.id as string
  }

  it('a rule wins over the same-name ledger, matches part of the name, and only for its direction', async () => {
    const power = await ledger('Electricity', 'Indirect Expenses')
    await ledger('TNEB Bill Desk', 'Sundry Creditors') // same name exists, but the rule says Electricity
    await rule('TNEB', power, 'payment')
    const paid = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 499900, payeeName: 'TNEB Bill Desk' })
    expect((await get(paid)).prefill).toMatchObject({ ledger_id: power, ledger_name: 'Electricity', ledger_source: 'rule', new_ledger: null, expense_ledger: null })
    // A refund from TNEB is money in: the money-out rule does not apply, the same-name ledger does.
    const refund = await read(clientId, { source: 'screenshot', direction: 'inflow', amountPaise: 1000, payerName: 'TNEB Bill Desk' })
    expect((await get(refund)).prefill).toMatchObject({ ledger_source: 'same_name', rule: null })
  })

  it('a bill: an expense rule replaces Purchases on the debit line, the seller stays the party', async () => {
    const freight = await ledger('Freight Charges', 'Indirect Expenses')
    await rule('Lakshmi Transport', freight, 'auto')
    const bill = await read(clientId, { source: 'bill', direction: 'outflow', amountPaise: 180000, partyName: 'Lakshmi Transport', billNo: 'LT-9' })
    const p = (await get(bill)).prefill
    expect(p).toMatchObject({ voucher_type_code: 'purchase', expense_ledger: { id: freight, name: 'Freight Charges' }, ledger_source: null })
    expect(p.new_ledger).toEqual({ name: 'Lakshmi Transport', group: 'Sundry Creditors' })
  })

  it('a posted voucher does not teach the next one: without a rule, a payee with no same-name ledger stays new', async () => {
    const first = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 2000, payeeName: 'Kannan Tea Stall' })
    expect((await api(`${C()}/captures/${first}/post`, h.owner, { method: 'POST', body: payment('2026-11-12', 2000, L.rent) })).status).toBe(201)
    const next = await read(clientId, { source: 'screenshot', direction: 'outflow', amountPaise: 3000, payeeName: 'Kannan Tea Stall' })
    expect((await get(next)).prefill).toMatchObject({ ledger_id: null, ledger_source: null, new_ledger: { name: 'Kannan Tea Stall' } })
  })
})
