/**
 * Screenshots → Data entry (LedgerLens addition; not in AuditOS).
 *
 * LedgerLens already reads what a client sends — UPI screenshots, bills and WhatsApp payment messages — into
 * `transactions` rows under that client. A Data entry company is linked to a client, so this lists those reads for
 * the company, and turns one into a normal voucher only when a person posts it from the voucher form. Nothing is
 * ever posted on its own. de_capture_postings records which capture became which voucher (or was skipped).
 *
 *   GET  /companies/:id/captures?status=waiting|done|skipped
 *   GET  /companies/:id/captures/:txId                 one capture, with what the voucher form should prefill
 *   POST /companies/:id/captures/:txId/post            body = a voucher (same as POST /vouchers); posts + links it.
 *                                                      Optional new_ledger {name, group}: the payee has no ledger yet —
 *                                                      it is created in the same transaction and used wherever a line
 *                                                      or the party says ledger_id "new".
 *   POST /companies/:id/captures/:txId/skip            "not for the books"
 *   POST /companies/:id/captures/:txId/unskip
 *   POST /companies/:id/captures/:txId/to-review       "Back to Review": an approved one not entered yet goes back to Review
 *   GET  /companies/:id/vouchers/:voucherId/capture    the capture a voucher came from (or null)
 *
 * Which ledger a screenshot's voucher is filled with: a Party rule that matches the name (the company's
 * categorize rules, shared with Banking — only the rules a person adds; nothing is learned from past vouchers),
 * else a ledger with the same name, else a new party ledger. DR/CR always follows the voucher type: receipt = bank Dr / party Cr, payment =
 * party Dr / bank Cr, bill = purchases (or the rule's expense ledger) Dr / seller Cr.
 *
 * The old Bookkeeping's data is only read here, never changed.
 */
import { and, captures, deCapturePostings, deCompanies, deLedgers, deVouchers, eq, ne, sql, transactionEdits, transactions } from '@ledgerlens/db'
import { audit, scheduleRetally } from '@ledgerlens/server'
import type { Router } from './lib/router'
import { ApiError, handler, ok } from './lib/http'
import { can, requireSession, type Session } from './lib/auth'
import { writeAudit } from './lib/audit'
import { currentCtx, rawTx } from './lib/prisma'
import { BookkeepingVoucherService } from './services/BookkeepingVoucherService'
import { BookkeepingLedgerService } from './services/BookkeepingLedgerService'
import { z } from 'zod'
import { partyLedgerNames, syncPostedParty } from './partyNames'
import { assertClientVisible } from './lib/scope'
import { parse, toPostInput, voucherSchema } from './routes.extended'
import { loadDbRules, type RuleRow } from './services/BookkeepingBankCategorizeService'

const C = '/companies/:id'
/** Only what a client sent and LedgerLens read. Typed-in (manual) entries of the old Bookkeeping are not captures. */
type Source = 'screenshot' | 'bill' | 'text' // the SQL filter in load() lists the same three

function requireRead(s: Session) {
  if (!can(s, 'tools.audit_automation.bookkeeping.voucher.read')) throw ApiError.forbidden('You do not have permission to view Tally vouchers.')
}
function requireManage(s: Session) {
  if (!can(s, 'tools.audit_automation.bookkeeping.voucher.manage')) throw ApiError.forbidden('You do not have permission to create or alter Tally vouchers.')
}

/** in_review: the AI flagged an issue and it waits in Review. Sure readings (auto_approved) and approved ones are ready to post. */
export type CaptureState = 'waiting' | 'done' | 'skipped' | 'in_review'

interface Row {
  id: string
  capture_id: string | null
  source: string
  direction: string
  amount_paise: number | null
  txn_at: Date | string | null
  created_at: Date | string
  utr: string | null
  upi_txn_id: string | null
  provider: string
  txn_status: string
  pay_mode: string
  bill_no: string | null
  party_name: string | null
  payer_name: string | null
  payee_name: string | null
  remarks: string | null
  narration: string | null
  review_state: string
  kind: string | null
  text_body: string | null
  caption: string | null
  document_name: string | null
  mime: string | null
  has_file: boolean
  file_deleted: boolean
  posting_status: string | null
  voucher_id: string | null
  voucher_number: string | null
  voucher_status: string | null
  voucher_type_code: string | null
  duplicate_voucher_id: string | null
  duplicate_voucher_number: string | null
  named_ledger_id: string | null
  named_ledger_name: string | null
  bank_name: string | null
  bank_last4: string | null
  bank_kind: string | null
  bank_ledger_id: string | null
  bank_ledger_name: string | null
}

/** Stands for "the new ledger" in a posted voucher's lines until the server creates it. */
export const NEW_LEDGER = 'new'
/** Where a payee's new ledger goes: whoever we pay (or who billed us) is a creditor; whoever pays us, a debtor. */
const NEW_LEDGER_GROUPS = ['Sundry Creditors', 'Sundry Debtors'] as const

/** A date as the client saw it (India), 'YYYY-MM-DD'. */
const istDate = (d: Date | string | null) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : null)
const counterpartyOf = (r: Pick<Row, 'party_name' | 'payer_name' | 'payee_name' | 'direction'>) =>
  (r.party_name || (r.direction === 'inflow' ? r.payer_name : r.payee_name) || '').trim() || null
const PROVIDER: Record<string, string> = { gpay: 'GPay', phonepe: 'PhonePe', paytm: 'Paytm', bhim: 'BHIM', bank_app: 'Bank app' }
const MODE: Record<string, string> = { upi: 'UPI', cash: 'Cash', card: 'Card', bank_transfer: 'Bank transfer', cheque: 'Cheque' }

/** A Party rule that matched this capture's name (Data entry → Masters → Party rules), with whether its ledger is a party. */
type RuleHit = { id: string; pattern: string; label: string | null; ledgerId: string; ledgerName: string; isParty: boolean }

function present(r: Row, rule: RuleHit | null = null) {
  const active = r.posting_status === 'posted' && r.voucher_id && r.voucher_status !== 'cancelled'
  const state: CaptureState = active ? 'done' : r.posting_status === 'skipped' ? 'skipped' : r.review_state === 'approved' || r.review_state === 'auto_approved' ? 'waiting' : 'in_review'
  const counterparty = counterpartyOf(r)
  const voucherType = r.source === 'bill' ? 'purchase' : r.direction === 'inflow' ? 'receipt' : 'payment'
  const via = PROVIDER[r.provider] ?? MODE[r.pay_mode] ?? null
  const ref = r.utr || r.upi_txn_id || null
  const message = r.kind === 'text' ? (r.text_body ?? r.narration) : (r.caption ?? null)
  const narration = !counterparty && r.source === 'text' && message ? message.trim() : [
    r.source === 'bill'
      ? `Bill${r.bill_no ? ` ${r.bill_no}` : ''}${counterparty ? ` from ${counterparty}` : ''}`
      : `${voucherType === 'receipt' ? 'Received from' : 'Paid to'} ${counterparty ?? 'unknown'}`,
    via ? `(${via})` : null,
    ref ? `UTR ${ref}` : null,
  ].filter(Boolean).join(' ')
  return {
    id: r.id,
    state,
    source: r.source as Source,
    direction: r.direction,
    amount_paise: r.amount_paise,
    date: istDate(r.txn_at) ?? istDate(r.created_at),
    counterparty,
    utr: ref,
    bill_no: r.bill_no,
    pay_mode: r.pay_mode,
    provider: r.provider,
    txn_status: r.txn_status,
    review_state: r.review_state,
    message,
    file: r.capture_id && r.has_file && !r.file_deleted
      ? { url: `/api/captures/${r.capture_id}/image`, is_pdf: (r.mime ?? '').includes('pdf'), name: r.document_name }
      : null,
    voucher: r.voucher_id ? { id: r.voucher_id, number: r.voucher_number, status: r.voucher_status, type: r.voucher_type_code } : null,
    previous_voucher_cancelled: r.posting_status === 'posted' && r.voucher_status === 'cancelled',
    duplicate_of: r.duplicate_voucher_id && !active ? { id: r.duplicate_voucher_id, number: r.duplicate_voucher_number } : null,
    prefill: prefillOf(r, rule, voucherType, counterparty, narration, ref),
  }
}

function prefillOf(r: Row, rule: RuleHit | null, voucherType: 'purchase' | 'receipt' | 'payment', counterparty: string | null, narration: string, ref: string | null) {
  // A bill's party is the seller. A rule pointing at an expense ledger (TNEB → Electricity) puts that ledger on the
  // debit line instead of Purchases; a rule pointing at a party ledger is the party. For a payment or receipt the
  // rule's ledger is simply the other side of the bank / cash line.
  const ruleIsParty = !!rule && (voucherType !== 'purchase' || rule.isParty)
  const partyId = ruleIsParty ? rule.ledgerId : r.named_ledger_id
  return {
    voucher_type_code: voucherType,
    cash: r.pay_mode === 'cash' || r.bank_kind === 'cash',
    narration,
    reference_number: r.source === 'bill' ? r.bill_no : ref,
    // The payee's ledger: your Party rule for this name, else the one used last time, else a ledger with the same
    // name, else a new one.
    ledger_id: partyId,
    ledger_name: ruleIsParty ? rule.ledgerName : r.named_ledger_name,
    ledger_source: (ruleIsParty ? 'rule' : r.named_ledger_id ? 'same_name' : null) as 'rule' | 'same_name' | null,
    new_ledger: !partyId && counterparty
      ? { name: counterparty, group: voucherType === 'receipt' ? NEW_LEDGER_GROUPS[1] : NEW_LEDGER_GROUPS[0] }
      : null,
    /** A bill whose Party rule names an expense ledger: debit that ledger instead of Purchases. */
    expense_ledger: rule && !ruleIsParty ? { id: rule.ledgerId, name: rule.ledgerName } : null,
    /** The Party rule that chose a ledger here (null when none matched). */
    rule: rule ? { id: rule.id, pattern: rule.pattern, label: rule.label } : null,
    // The account the money moved through, as read from the screenshot, and the bank ledger with that account number.
    bank: r.bank_kind === 'bank' && (r.bank_name || r.bank_last4)
      ? { name: r.bank_name, last4: r.bank_last4, ledger_id: r.bank_ledger_id, ledger_name: r.bank_ledger_name }
      : null,
  }
}
export type CaptureItem = ReturnType<typeof present>

/**
 * The company's Party rules (the same rules Banking uses for statement lines), each with whether its ledger is a
 * party — under Sundry Debtors / Sundry Creditors, at any depth.
 */
async function partyRules(companyId: string): Promise<(RuleRow & { isParty: boolean })[]> {
  const rules = await loadDbRules(companyId)
  if (!rules.length) return []
  const ids = [...new Set(rules.map((r) => r.counterLedgerId))]
  const party = (await rawTx().execute(sql`
    with recursive up as (
      select l.id as ledger_id, g.id as group_id, g.parent_group_id, g.name from ${deLedgers} l join de_groups g on g.id = l.group_id
       where l.company_id = ${companyId} and l.id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})
      union all
      select up.ledger_id, g.id, g.parent_group_id, g.name from up join de_groups g on g.id = up.parent_group_id
    )
    select distinct ledger_id from up where name in ('Sundry Debtors', 'Sundry Creditors')`)) as unknown as { ledger_id: string }[]
  const isParty = new Set(party.map((p) => p.ledger_id))
  return rules.map((r) => ({ ...r, isParty: isParty.has(r.counterLedgerId) }))
}

/** The first rule (by priority) whose text is found in the capture's name or message, for the money's direction. */
export function ruleFor(rules: (RuleRow & { isParty: boolean })[], r: Pick<Row, 'party_name' | 'payer_name' | 'payee_name' | 'direction' | 'source' | 'remarks' | 'text_body'>): RuleHit | null {
  const name = counterpartyOf(r)
  const haystack = [name, r.remarks, r.source === 'text' ? r.text_body : null].filter(Boolean).join(' \n ')
  if (!haystack) return null
  const way = r.source === 'bill' || r.direction !== 'inflow' ? 'payment' : 'receipt'
  const hit = rules.find((x) => (x.direction === 'auto' || x.direction === way) && x.compiled.test(haystack))
  return hit ? { id: hit.id, pattern: hit.pattern, label: hit.label, ledgerId: hit.counterLedgerId, ledgerName: hit.counterLedgerName, isParty: hit.isParty } : null
}

async function presentAll(companyId: string, rows: Row[]) {
  const rules = await partyRules(companyId)
  return rows.map((r) => present(r, rules.length ? ruleFor(rules, r) : null))
}

async function companyClient(companyId: string): Promise<string | null> {
  const [c] = await rawTx().select({ clientId: deCompanies.clientId }).from(deCompanies).where(and(eq(deCompanies.firmId, currentCtx().firmId), eq(deCompanies.id, companyId)))
  if (!c) throw ApiError.notFound('Company not found.')
  return c.clientId
}

/** The captures of the company's client, newest first, each with its posting, a duplicate hint and a same-name ledger. */
async function load(companyId: string, clientId: string, txId?: string): Promise<Row[]> {
  const firmId = currentCtx().firmId
  const res = await rawTx().execute(sql`
    select t.id, t.capture_id, t.source, t.direction, t.amount_paise, t.txn_at, t.created_at, t.utr, t.upi_txn_id,
           t.provider, t.txn_status, t.pay_mode, t.bill_no, t.party_name, t.payer_name, t.payee_name, t.remarks,
           t.narration, t.review_state,
           c.kind, c.text_body, c.caption, c.document_name, c.mime,
           (c.image_key is not null or c.original_key is not null) as has_file, (c.image_deleted_at is not null) as file_deleted,
           p.status as posting_status, p.voucher_id, v.voucher_number, v.status as voucher_status, v.voucher_type_code,
           dup.id as duplicate_voucher_id, dup.voucher_number as duplicate_voucher_number,
           nm.id as named_ledger_id, nm.name as named_ledger_name,
           ba.bank_name, ba.last4 as bank_last4, ba.kind as bank_kind, bl.id as bank_ledger_id, bl.name as bank_ledger_name
      from ${transactions} t
      left join ${captures} c on c.id = t.capture_id
      left join ${deCapturePostings} p on p.transaction_id = t.id and p.company_id = ${companyId}
      left join ${deVouchers} v on v.id = p.voucher_id
      left join lateral (
        select dv.id, dv.voucher_number from ${deVouchers} dv
         where dv.company_id = ${companyId} and dv.deleted_at is null and dv.status <> 'cancelled'
           and coalesce(t.utr, t.upi_txn_id) is not null and dv.reference_number = coalesce(t.utr, t.upi_txn_id)
           and dv.id is distinct from p.voucher_id
         limit 1
      ) dup on true
      left join lateral (
        -- A ledger with the payee's name: case, spaces, dots and a leading "M/s" or "The" do not matter.
        select l.id, l.name from ${deLedgers} l
         where l.company_id = ${companyId} and l.deleted_at is null
           and ${norm(sql`l.name`)} = ${norm(sql`coalesce(t.party_name, case when t.direction = 'inflow' then t.payer_name else t.payee_name end)`)}
           and ${norm(sql`l.name`)} <> ''
         order by l.created_at
         limit 1
      ) nm on true
      left join bank_accounts ba on ba.id = t.account_id
      left join lateral (
        -- The bank ledger whose account number ends in the same 4 digits as the account on the screenshot.
        select l.id, l.name from ${deLedgers} l
         where l.company_id = ${companyId} and l.deleted_at is null and ba.last4 is not null
           and right(regexp_replace(coalesce(l.bank_account_number, ''), '[^0-9]', '', 'g'), 4) = ba.last4
         order by l.created_at
         limit 1
      ) bl on true
     where t.firm_id = ${firmId} and t.client_id = ${clientId}
       and t.source in ('screenshot', 'bill', 'text')
       and t.review_state not in ('rejected', 'duplicate')
       and t.txn_status <> 'failed'
       ${txId ? sql`and t.id = ${txId}` : sql``}
     order by coalesce(t.txn_at, t.created_at) desc
     limit 1000`)
  return res as unknown as Row[]
}

/** A name reduced for comparing: lower case, a leading "M/s" / "Ms" / "The" dropped, only letters and digits kept. */
function norm(x: ReturnType<typeof sql>) {
  return sql`regexp_replace(regexp_replace(lower(coalesce(${x}, '')), '^\\s*(m/s\\.?|ms\\.?|the)\\s+', ''), '[^a-z0-9]+', '', 'g')`
}

/** The company's screenshots with no voucher yet — approved (waiting) or still in Review (empty when the company has no client). */
export async function waitingCaptures(companyId: string): Promise<CaptureItem[]> {
  const clientId = await companyClient(companyId)
  if (!clientId) return []
  return (await presentAll(companyId, await load(companyId, clientId))).filter((i) => i.state === 'waiting' || i.state === 'in_review')
}

async function one(companyId: string, txId: string) {
  const clientId = await companyClient(companyId)
  if (!clientId) throw ApiError.notFound('This company is not linked to a client.')
  const [r] = await load(companyId, clientId, txId)
  if (!r) throw ApiError.notFound('Screenshot not found for this company.')
  return (await presentAll(companyId, [r]))[0]!
}

/** The ledger the person chose for this payee: the other side of the bank/cash line. */
function chosenLedger(b: { voucher_type_code?: string; party_ledger_id?: string | null; entries?: { ledger_id: string; entry_type: 'dr' | 'cr' }[] }): string | null {
  const entries = b.entries ?? []
  if (b.voucher_type_code === 'payment') return entries.find((e) => e.entry_type === 'dr')?.ledger_id ?? null
  if (b.voucher_type_code === 'receipt') return entries.find((e) => e.entry_type === 'cr')?.ledger_id ?? null
  return b.party_ledger_id ?? entries.find((e) => e.entry_type === (b.voucher_type_code === 'purchase' ? 'cr' : 'dr'))?.ledger_id ?? null
}

/** The payee's ledger, made from the screenshot's name — or the existing one, if a ledger of that name appeared since. */
async function newPartyLedger(s: Session, companyId: string, name: string, groupName: (typeof NEW_LEDGER_GROUPS)[number], req: Parameters<typeof writeAudit>[0]['req']) {
  if (!can(s, 'tools.audit_automation.bookkeeping.master.manage', 'self')) throw ApiError.forbidden('You do not have permission to create ledgers. Pick an existing ledger instead.')
  const [same] = (await rawTx().execute(sql`
    select id from ${deLedgers} where company_id = ${companyId} and deleted_at is null and ${norm(sql`name`)} = ${norm(sql`${name}`)} limit 1`)) as unknown as { id: string }[]
  if (same) return same.id
  const [g] = (await rawTx().execute(sql`
    select id from de_groups where company_id = ${companyId} and deleted_at is null and name = ${groupName} limit 1`)) as unknown as { id: string }[]
  if (!g) throw ApiError.badRequest(`This company has no "${groupName}" group to put ${name} in. Pick a ledger instead.`)
  const l = await BookkeepingLedgerService.create(s, companyId, { name, groupId: g.id })
  await writeAudit({
    actorUserId: s.userId, action: 'tally.ledger_created', entityType: 'TallyLedger', entityId: l.id,
    after: { company_id: companyId, name: l.name, group_id: l.group_id, from_screenshot: true }, req,
  })
  return l.id
}

export function registerDataEntryCaptureRoutes(router: Router): void {
  router.get(`${C}/captures`, handler(async (req, res) => {
    const s = requireSession(req); requireRead(s)
    const clientId = await companyClient(req.params.id)
    if (!clientId) return ok(res, { linked: false, client_id: null, items: [], counts: { waiting: 0, done: 0, skipped: 0, in_review: 0 } })
    const all = await presentAll(req.params.id, await load(req.params.id, clientId))
    const counts = { waiting: 0, done: 0, skipped: 0, in_review: 0 }
    for (const i of all) counts[i.state]++
    const want = typeof req.query.status === 'string' && req.query.status in counts ? (req.query.status as CaptureState) : 'waiting'
    ok(res, { linked: true, client_id: clientId, items: all.filter((i) => i.state === want), counts })
  }))

  router.get(`${C}/captures/:txId`, handler(async (req, res) => {
    const s = requireSession(req); requireRead(s)
    ok(res, await one(req.params.id, req.params.txId))
  }))

  router.post(`${C}/captures/:txId/post`, handler(async (req, res) => {
    const s = requireSession(req); requireManage(s)
    const companyId = req.params.id
    const item = await one(companyId, req.params.txId)
    if (item.state === 'done') throw ApiError.conflict('already_posted', `This was already entered as voucher ${item.voucher?.number}.`, { voucher_id: item.voucher?.id })
    if (item.state === 'in_review') throw ApiError.conflict('not_reviewed', 'Approve this screenshot in Review first — a voucher is made only from a checked screenshot.')
    const b = parse(voucherSchema, req.body, 'Invalid voucher.')
    if (!b.voucher_type_id && !b.voucher_type_code) throw ApiError.badRequest('voucher_type_id or voucher_type_code is required.')
    const nl = parse(z.object({ new_ledger: z.object({ name: z.string().trim().min(1).max(200), group: z.enum(NEW_LEDGER_GROUPS) }).nullable().optional() }), req.body, 'Invalid new ledger.').new_ledger
    const usesNew = b.party_ledger_id === NEW_LEDGER || (b.entries ?? []).some((e) => e.ledger_id === NEW_LEDGER)
    if (usesNew && !nl) throw ApiError.badRequest('new_ledger is required when a line uses the new ledger.')
    if (nl && usesNew) {
      // Created here, in the voucher's own transaction: if the voucher is refused, the ledger is not left behind.
      const id = await newPartyLedger(s, companyId, nl.name, nl.group, req)
      if (b.party_ledger_id === NEW_LEDGER) b.party_ledger_id = id
      for (const e of b.entries ?? []) if (e.ledger_id === NEW_LEDGER) e.ledger_id = id
    }
    const v = await BookkeepingVoucherService.create(s, companyId, toPostInput(b))
    const ledgerId = chosenLedger({ voucher_type_code: v.voucher_type_code, party_ledger_id: b.party_ledger_id, entries: b.entries })
    const [taken] = await rawTx()
      .insert(deCapturePostings)
      .values({
        firmId: currentCtx().firmId, tallyCompanyId: companyId, transactionId: item.id, status: 'posted', voucherId: v.id,
        counterparty: item.counterparty, ledgerId, createdByUserId: s.userId, auto: false,
      })
      .onConflictDoUpdate({
        target: [deCapturePostings.tallyCompanyId, deCapturePostings.transactionId],
        set: { status: 'posted', voucherId: v.id, counterparty: item.counterparty, ledgerId, createdByUserId: s.userId, auto: false, error: null, updatedAt: new Date() },
        // Books' own posting may have landed while this voucher was made: then this one is not kept (the whole request rolls back).
        setWhere: sql`not (${deCapturePostings.status} = 'posted' and exists (select 1 from ${deVouchers} dv where dv.id = ${deCapturePostings.voucherId} and dv.deleted_at is null and dv.status <> 'cancelled'))`,
      })
      .returning({ id: deCapturePostings.id })
    if (!taken) throw ApiError.conflict('already_posted', 'Books entered this on its own a moment ago — no second voucher was made.')
    // One set of names: posted to a party ledger, the outside entry now shows that ledger's name.
    await syncPostedParty(companyId, item.id, ledgerId, s.userId)
    await writeAudit({
      actorUserId: s.userId, action: 'tally.voucher_created', entityType: 'TallyVoucher', entityId: v.id,
      after: { company_id: companyId, voucher_number: v.voucher_number, type: v.voucher_type_code, date: v.date, total_paise: v.grand_total_paise, from_capture: item.id },
      req,
    })
    ok(res, { voucher: v, capture_id: item.id }, 201)
  }))

  // "Back to Review": the same as Review's Undo (reopen) — approved → needs_review, recorded in the entry's history,
  // its transfer pair follows, and the tally re-runs. Only while no voucher was made from it.
  router.post(`${C}/captures/:txId/to-review`, handler(async (req, res) => {
    const s = requireSession(req); requireManage(s)
    const item = await one(req.params.id, req.params.txId)
    if (item.state === 'done') throw ApiError.conflict('already_posted', `Voucher ${item.voucher?.number} was made from this. Cancel that voucher first.`)
    const firmId = currentCtx().firmId
    const tx = rawTx()
    const [t] = await tx.select().from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.id, item.id)))
    if (!t) throw ApiError.notFound('Screenshot not found.')
    const group = t.transferId
      ? await tx.select().from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.transferId, t.transferId), ne(transactions.reviewState, 'needs_review')))
      : t.reviewState === 'needs_review' ? [] : [t]
    for (const o of group) {
      await tx.update(transactions).set({ reviewState: 'needs_review', reviewedBy: s.userId, reviewedAt: new Date() }).where(eq(transactions.id, o.id))
      await tx.insert(transactionEdits).values({ firmId, transactionId: o.id, userId: s.userId, field: 'review_state', oldValue: o.reviewState, newValue: 'needs_review' })
    }
    if (group.length) {
      await scheduleRetally(tx, firmId, t.clientId, t.txnAt, 'review-reopen')
      await audit(tx, { firmId, actorUserId: s.userId, action: 'transaction.reopen', entity: 'transaction', entityId: t.id, meta: { from: t.reviewState, note: 'Back to Review from Data entry', companyId: req.params.id } })
    }
    ok(res, { id: item.id, state: 'in_review' })
  }))

  router.post(`${C}/captures/:txId/skip`, handler(async (req, res) => {
    const s = requireSession(req); requireManage(s)
    const item = await one(req.params.id, req.params.txId)
    if (item.state === 'done') throw ApiError.conflict('already_posted', `This was already entered as voucher ${item.voucher?.number}. Cancel that voucher first.`)
    await rawTx()
      .insert(deCapturePostings)
      .values({ firmId: currentCtx().firmId, tallyCompanyId: req.params.id, transactionId: item.id, status: 'skipped', counterparty: item.counterparty, createdByUserId: s.userId })
      .onConflictDoUpdate({
        target: [deCapturePostings.tallyCompanyId, deCapturePostings.transactionId],
        set: { status: 'skipped', voucherId: null, createdByUserId: s.userId, updatedAt: new Date() },
      })
    await writeAudit({ actorUserId: s.userId, action: 'tally.capture_skipped', entityType: 'TallyCapture', entityId: item.id, after: { company_id: req.params.id }, req })
    ok(res, { id: item.id, state: 'skipped' })
  }))

  router.post(`${C}/captures/:txId/unskip`, handler(async (req, res) => {
    const s = requireSession(req); requireManage(s)
    const item = await one(req.params.id, req.params.txId)
    if (item.state !== 'skipped') throw ApiError.conflict('not_skipped', 'This is not skipped.')
    await rawTx()
      .delete(deCapturePostings)
      .where(and(eq(deCapturePostings.tallyCompanyId, req.params.id), eq(deCapturePostings.transactionId, item.id), eq(deCapturePostings.status, 'skipped')))
    await writeAudit({ actorUserId: s.userId, action: 'tally.capture_unskipped', entityType: 'TallyCapture', entityId: item.id, after: { company_id: req.params.id }, req })
    ok(res, { id: item.id, state: 'waiting' })
  }))

  // The outside party pick list: the party ledgers of the Data entry company linked to this client.
  router.get('/clients/:clientId/party-names', handler(async (req, res) => {
    const s = requireSession(req); requireRead(s)
    await assertClientVisible(s, req.params.clientId)
    ok(res, { names: await partyLedgerNames(req.params.clientId) })
  }))

  router.get(`${C}/vouchers/:voucherId/capture`, handler(async (req, res) => {
    const s = requireSession(req); requireRead(s)
    const [p] = await rawTx()
      .select({ txId: deCapturePostings.transactionId })
      .from(deCapturePostings)
      .where(and(eq(deCapturePostings.tallyCompanyId, req.params.id), eq(deCapturePostings.voucherId, req.params.voucherId)))
    if (!p) return ok(res, null)
    ok(res, await one(req.params.id, p.txId))
  }))
}
