import 'server-only'
import { and, auditLog, bankAccounts, bankLines, bankStatements, captures, clientDocuments, deCapturePostings, deOrderConversions, deVouchers, eq, inArray, like, transactions, type Tx } from '@ledgerlens/db'
import { enqueue, publish, scheduleBooksSync } from '@ledgerlens/server'
import { forgetKanakku, kanakkuBehind } from '@ledgerlens/server/kanakku-records'
import { HttpError } from '../../shared/server/context'
import type { OwnerContext } from '../../owner/server/owner'
import { DELETE as deleteStatement } from './routes/api/statements/[id]/route'
import { DELETE as deleteDocument } from './routes/api/documents/[id]/route'
import { DELETE as deleteCapture } from './routes/api/captures/[id]/route'
import { dropOpenings } from './autoBooks'
import { inOwnerBooks } from './ownerVouchers'
import { currentCtx } from './lib/prisma'
import { BookkeepingVoucherService } from './services/BookkeepingVoucherService'

/** Bank lines these entries explained are open again: the money did move, so the line asks what it was. */
const reopenLines = (tx: Tx, o: OwnerContext, txIds: string[]) =>
  tx.update(bankLines).set({ transactionId: null, matchState: 'unmatched' }).where(and(eq(bankLines.firmId, o.firmId), inArray(bankLines.transactionId, txIds)))

async function after(o: OwnerContext) {
  // Open screens (Reports, Vouchers, Questions, Home) show it at once, on every tab.
  await publish(o.firmId, { type: 'books', clientId: o.clientId, posted: 0, cancelled: 1, failed: 0 }).catch(() => undefined)
  await scheduleBooksSync(o.firmId, o.clientId, 'owner-delete')
  await enqueue('reconcile', { firmId: o.firmId, clientId: o.clientId, reason: 'owner-delete' }, { jobId: `owner-del-${o.clientId}-${Math.floor(Date.now() / 5_000)}`, delay: 5_000 }).catch(() => undefined)
}

/**
 * User login · delete a voucher: it is gone for good (no history of it is kept in Books) and the entry it was made from
 * leaves the Ledger, so the automatic sync does not post it again.
 */
export async function deleteOwnerVoucher(o: OwnerContext, id: string): Promise<void> {
  await inOwnerBooks(o, null, async (s, companyId) => {
    const v = await BookkeepingVoucherService.get(s, companyId, id)
    if (v.status !== 'active') throw new HttpError(409, 'This voucher is deleted already.')
    await BookkeepingVoucherService.cancel(s, companyId, id, 'Deleted by the user')
    const { tx } = currentCtx()
    const ids = (await tx.select({ id: deCapturePostings.transactionId }).from(deCapturePostings).where(and(eq(deCapturePostings.tallyCompanyId, companyId), eq(deCapturePostings.voucherId, id)))).map((p) => p.id)
    if (ids.length) {
      await tx.update(transactions).set({ reviewState: 'rejected', reviewedBy: o.user.id, reviewedAt: new Date(), updatedAt: new Date() }).where(and(eq(transactions.firmId, o.firmId), inArray(transactions.id, ids)))
      await reopenLines(tx, o, ids)
      await forgetKanakku(tx, o.clientId, { entryIds: ids })
    }
    // Made from a purchase order: the order gets its quantity back.
    await tx.delete(deOrderConversions).where(and(eq(deOrderConversions.tallyCompanyId, companyId), eq(deOrderConversions.invoiceVoucherId, id)))
    await tx.delete(deVouchers).where(and(eq(deVouchers.firmId, o.firmId), eq(deVouchers.tallyCompanyId, companyId), eq(deVouchers.id, id)))
    await tx.insert(auditLog).values({ firmId: o.firmId, actorUserId: o.user.id, action: 'voucher.delete', entity: 'voucher', entityId: id, meta: { number: v.voucher_number, entries: ids, owner: true } })
  })
  await after(o)
}

const passed = async (r: Response) => {
  if (!r.ok) throw new HttpError(r.status, ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? 'It could not be deleted.')
}
const call = (id: string) => [new Request('http://local/', { method: 'DELETE' }), { params: Promise.resolve({ id }) }] as const

/** User login · delete something sent: the photo, file or message, what was read from it, and its vouchers. */
export async function deleteOwnerSend(o: OwnerContext, id: string): Promise<void> {
  const found = await o.db(async (tx) => {
    const [cap] = await tx.select({ id: captures.id, status: captures.status, note: captures.error, kind: captures.kind, text: captures.textBody }).from(captures).where(and(eq(captures.firmId, o.firmId), eq(captures.clientId, o.clientId), eq(captures.id, id)))
    if (!cap) return null
    return {
      cap,
      statements: await tx.select({ id: bankStatements.id, accountId: bankStatements.bankAccountId, opening: bankStatements.openingBalancePaise }).from(bankStatements).where(and(eq(bankStatements.firmId, o.firmId), eq(bankStatements.captureId, id))),
      documents: await tx.select({ id: clientDocuments.id }).from(clientDocuments).where(and(eq(clientDocuments.firmId, o.firmId), eq(clientDocuments.captureId, id))),
      entries: (await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.firmId, o.firmId), eq(transactions.captureId, id)))).map((t) => t.id),
    }
  })
  if (!found) throw new HttpError(404, 'It is deleted already.')
  const behind = await o.db((tx) => kanakkuBehind(tx, o.clientId, found.entries, [id]))
  if (found.cap.status === 'processing') throw new HttpError(409, 'It is being read now. Try again in a minute.')
  const lines = found.entries.length ? (await o.db((tx) => tx.select({ id: bankLines.id }).from(bankLines).where(and(eq(bankLines.firmId, o.firmId), inArray(bankLines.transactionId, found.entries))))).map((l) => l.id) : []
  // Entries only a statement made go with it (the statement's own delete does that).
  for (const st of found.statements) await passed(await deleteStatement(...call(st.id)))
  await dropOpenings(o.firmId, o.clientId, found.statements.flatMap((s) => (s.accountId && s.opening != null ? [{ accountId: s.accountId, paise: Number(s.opening) }] : [])))
  for (const d of found.documents) await passed(await deleteDocument(...call(d.id)))
  const r = await deleteCapture(...call(id))
  if (r.status === 409 && /another photo or bill/.test(await r.clone().text())) throw new HttpError(409, 'This is joined with another photo or bill you sent. Delete its voucher in Vouchers instead.')
  await passed(r)
  if (behind.length) await o.db((tx) => forgetKanakku(tx, o.clientId, { recordIds: behind }))
  // "SBI balance 45,000": the balance that message gave goes with it.
  if (found.cap.kind === 'text') {
    // Only what this message itself set (its note says so), and only when no other message still there set the same.
    const sets = (note: string | null, a: { name: string; paise: number }) =>
      (note ?? '').toLowerCase().split('. ').some((s) => s.startsWith(a.name.toLowerCase()) && s.includes(` opening ${a.paise < 0 ? '-' : ''}₹${(Math.abs(a.paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })} on `))
    const gave = await o.db(async (tx) => {
      const others = await tx.select({ note: captures.error }).from(captures).where(and(eq(captures.firmId, o.firmId), eq(captures.clientId, o.clientId), eq(captures.kind, 'text'), like(captures.error, '% opening %')))
      const a = (await tx.select({ id: bankAccounts.id, name: bankAccounts.bankName, paise: bankAccounts.openingBalancePaise }).from(bankAccounts).where(and(eq(bankAccounts.firmId, o.firmId), eq(bankAccounts.clientId, o.clientId), eq(bankAccounts.openingFromMessage, true)))).map((x) => ({ ...x, name: x.name ?? '', paise: Number(x.paise) })).filter((x) => sets(found.cap.note, x) && !others.some((c) => sets(c.note, x)))
      if (a.length) await tx.update(bankAccounts).set({ openingBalancePaise: 0, openingDate: null, openingFromMessage: false }).where(inArray(bankAccounts.id, a.map((x) => x.id)))
      return a.map((x) => ({ accountId: x.id, paise: Number(x.paise) }))
    })
    await dropOpenings(o.firmId, o.clientId, gave)
  }
  if (lines.length) await o.db((tx) => tx.update(bankLines).set({ transactionId: null, matchState: 'unmatched' }).where(and(eq(bankLines.firmId, o.firmId), inArray(bankLines.id, lines))))
  await after(o)
}
