import 'server-only'
import { and, deCapturePostings, deCompanies, deLedgers, deVoucherEntries, deVoucherItems, deVoucherRevisions, deVouchers, eq, ilike, isNull, transactions } from '@ledgerlens/db'
import { HttpError, type FirmContext } from '../../shared/server/context'
import type { OwnerContext } from '../../owner/server/owner'
import { editTransaction, reviewTransaction } from '../../ledger/server/txn-actions'
import { syncClientToBooks } from './autoBooks'
import { editSchema, getOwnerVoucher } from './ownerVouchers'

export interface CaptionResult { moved: boolean; voucherId: string; number: string | null; ledgers: string[]; message: string | null }

const parts = (s: string | null | undefined) => (s ?? '').split('·').map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean)

/**
 * What a corrected narration says the money was for: the words that are new ("Sales of Goods · paid to Ravi · UTR 1" →
 * "Goods purchased · paid to Ravi · UTR 1" = "Goods purchased"); when words were only taken out, the ones that are left.
 */
export function newWords(before: string | null | undefined, after: string | null | undefined): string {
  const had = new Set(parts(before).map((p) => p.toLowerCase()))
  const said = [...new Set(parts(after).filter((p) => !/^(utr\b|paid to\b|received from\b)/i.test(p)))]
  const fresh = said.filter((p) => !had.has(p.toLowerCase()))
  const cut = parts(after).length < parts(before).length
  return (fresh.length ? fresh : cut ? said : []).join(' · ').slice(0, 500)
}

/**
 * The caption (narration) of a voucher was corrected: its entry is read again with the new words, by the same rules as a
 * WhatsApp caption, and posted again; the old voucher is cancelled. When the words do not say which account (or the
 * voucher did not come from one entry, or its date / amount was changed by hand) nothing in Books moves.
 */
export async function followCaption(c: FirmContext, companyId: string, voucherId: string, narration: string): Promise<CaptionResult> {
  const stay = (message: string | null = null): CaptionResult => ({ moved: false, voucherId, number: null, ledgers: [], message })
  const at = await c.db(async (tx) => {
    const [v] = await tx.select({ narration: deVouchers.narration, date: deVouchers.date, total: deVouchers.totalDebitPaise, status: deVouchers.status, clientId: deCompanies.clientId })
      .from(deVouchers).innerJoin(deCompanies, eq(deCompanies.id, deVouchers.tallyCompanyId))
      .where(and(eq(deVouchers.firmId, c.firmId), eq(deVouchers.tallyCompanyId, companyId), eq(deVouchers.id, voucherId), isNull(deVouchers.deletedAt), isNull(deCompanies.deletedAt)))
    if (!v) throw new HttpError(404, 'Voucher not found.')
    const from = await tx.select({ auto: deCapturePostings.auto, id: transactions.id, clientId: transactions.clientId, source: transactions.source, billKind: transactions.billKind, transferId: transactions.transferId, paise: transactions.amountPaise, txnAt: transactions.txnAt })
      .from(deCapturePostings).innerJoin(transactions, eq(transactions.id, deCapturePostings.transactionId))
      .where(and(eq(deCapturePostings.firmId, c.firmId), eq(deCapturePostings.tallyCompanyId, companyId), eq(deCapturePostings.voucherId, voucherId)))
    const items = await tx.select({ id: deVoucherItems.id }).from(deVoucherItems).where(and(eq(deVoucherItems.firmId, c.firmId), eq(deVoucherItems.voucherId, voucherId))).limit(1)
    const suspense = await tx.select({ id: deVoucherEntries.id }).from(deVoucherEntries).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId))
      .where(and(eq(deVoucherEntries.firmId, c.firmId), eq(deVoucherEntries.voucherId, voucherId), ilike(deLedgers.name, 'suspense%'))).limit(1)
    const [made] = suspense.length ? await tx.select({ after: deVoucherRevisions.afterJson }).from(deVoucherRevisions)
      .where(and(eq(deVoucherRevisions.firmId, c.firmId), eq(deVoucherRevisions.voucherId, voucherId), eq(deVoucherRevisions.action, 'created'))).limit(1) : []
    return { v, from, items: items.length, firstWords: made?.after ? (JSON.parse(made.after) as { narration?: string | null }).narration ?? null : null }
  })
  const [t] = at.from
  // Still in Suspense with a reason written in an earlier edit that moved nothing: compared with the words it was first posted with, that reason counts now.
  const words = newWords(at.v.narration, narration) || (at.firstWords ? newWords(at.firstWords, narration) : '')
  if (!words || at.v.status !== 'active' || at.items || at.from.length !== 1 || !t?.auto || !t.clientId || t.clientId !== at.v.clientId) return stay()
  // A bill and a Kanakku record say their own accounts, and a transfer has two sides: the caption alone does not move them.
  if (t.source === 'bill' || t.source === 'kanakku' || t.billKind || t.transferId) return stay()
  const day = t.txnAt && new Date(t.txnAt.getTime() + 330 * 60_000).toISOString().slice(0, 10)
  if (Number(at.v.total) !== Number(t.paise) || at.v.date !== day) return stay('The date or amount of this voucher was changed by hand, so only its caption was saved.')

  await editTransaction(c, t.id, t.source === 'statement' ? { remarks: words } : { narration: words, remarks: words })
  const [now] = await c.db((tx) => tx.select({ state: transactions.reviewState }).from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, t.id))))
  if (now?.state === 'needs_review') await reviewTransaction(c, t.id, { action: 'approve', note: 'Caption corrected in Books' })
  await syncClientToBooks(c.firmId, t.clientId, { reread: t.id })

  return c.db(async (tx) => {
    const [p] = await tx.select({ voucherId: deCapturePostings.voucherId, error: deCapturePostings.error }).from(deCapturePostings)
      .where(and(eq(deCapturePostings.firmId, c.firmId), eq(deCapturePostings.tallyCompanyId, companyId), eq(deCapturePostings.transactionId, t.id)))
    if (!p?.voucherId || p.voucherId === voucherId) return stay(p?.error ?? 'The caption does not say which account this is.')
    // The caption stays exactly as it was typed.
    const [v] = await tx.update(deVouchers).set({ narration }).where(and(eq(deVouchers.firmId, c.firmId), eq(deVouchers.id, p.voucherId))).returning({ number: deVouchers.voucherNumber })
    const lines = await tx.select({ name: deLedgers.name }).from(deVoucherEntries).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId))
      .where(and(eq(deVoucherEntries.firmId, c.firmId), eq(deVoucherEntries.voucherId, p.voucherId)))
    return { moved: true, voucherId: p.voucherId, number: v?.number ?? null, ledgers: [...new Set(lines.map((l) => l.name))], message: null }
  })
}

/** User login: the note alone was changed → the accounts follow it. Null = anything else was changed, or nothing moved: saved as usual. */
export async function ownerCaption(o: OwnerContext, id: string, input: unknown): Promise<{ version: number } | null> {
  const b = editSchema.parse(input)
  const v = await getOwnerVoucher(o, id)
  if (v.version !== b.version || !b.narration || b.narration === v.narration || b.date !== v.date || (b.reference !== undefined && (b.reference || null) !== (v.reference || null))) return null
  const old = new Map(v.lines.map((l) => [l.id, l]))
  if (b.lines.length !== old.size || !b.lines.every((l) => {
    const e = l.id ? old.get(l.id) : undefined
    return e && e.ledgerId === l.ledgerId && e.side === l.side && e.amountPaise === l.amountPaise && (!l.name || l.name.toLowerCase() === e.ledger.toLowerCase())
  })) return null
  const [co] = await o.db((tx) => tx.select({ id: deVouchers.tallyCompanyId }).from(deVouchers).where(and(eq(deVouchers.firmId, o.firmId), eq(deVouchers.id, id))))
  const r = await followCaption(o, co!.id, id, b.narration)
  return r.moved ? { version: (await getOwnerVoucher(o, r.voucherId)).version } : null
}
