import 'server-only'
import { and, auditLog, bankAccounts, bankLines, bankStatements, captures, clientDocuments, deBankStatementLines, deCapturePostings, deVoucherEntries, deVouchers, entryProofs, eq, inArray, isNotNull, transactions, type Tx } from '@ledgerlens/db'
import { enqueue, scheduleBooksSync } from '@ledgerlens/server'
import { HttpError } from '../../shared/server/context'
import type { OwnerContext } from '../../owner/server/owner'
import { DELETE as deleteStatement } from '../../statements/server/routes/api/statements/[id]/route'
import { DELETE as deleteDocument } from '../../clients/server/routes/api/documents/[id]/route'
import { DELETE as deleteCapture } from './routes/api/captures/[id]/route'
import { dropOpenings, removeEntriesFromBooks } from './autoBooks'
import { inOwnerBooks } from './ownerVouchers'
import { currentCtx } from './lib/prisma'
import { BookkeepingVoucherService } from './services/BookkeepingVoucherService'

/** Bank lines these entries explained are open again: the money did move, so the line asks what it was. */
const reopenLines = (tx: Tx, o: OwnerContext, txIds: string[]) =>
  tx.update(bankLines).set({ transactionId: null, matchState: 'unmatched' }).where(and(eq(bankLines.firmId, o.firmId), inArray(bankLines.transactionId, txIds)))

async function after(o: OwnerContext) {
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
    }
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
    const [cap] = await tx.select({ id: captures.id, status: captures.status, kind: captures.kind, text: captures.textBody }).from(captures).where(and(eq(captures.firmId, o.firmId), eq(captures.clientId, o.clientId), eq(captures.id, id)))
    if (!cap) return null
    return {
      cap,
      statements: await tx.select({ id: bankStatements.id, accountId: bankStatements.bankAccountId, opening: bankStatements.openingBalancePaise }).from(bankStatements).where(and(eq(bankStatements.firmId, o.firmId), eq(bankStatements.captureId, id))),
      documents: await tx.select({ id: clientDocuments.id }).from(clientDocuments).where(and(eq(clientDocuments.firmId, o.firmId), eq(clientDocuments.captureId, id))),
      entries: (await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.firmId, o.firmId), eq(transactions.captureId, id)))).map((t) => t.id),
    }
  })
  if (!found) throw new HttpError(404, 'It is deleted already.')
  if (found.cap.status === 'processing') throw new HttpError(409, 'It is being read now. Try again in a minute.')
  const lines = found.entries.length ? (await o.db((tx) => tx.select({ id: bankLines.id }).from(bankLines).where(and(eq(bankLines.firmId, o.firmId), inArray(bankLines.transactionId, found.entries))))).map((l) => l.id) : []
  for (const st of found.statements) {
    // Entries only this statement made go with it, with their vouchers and the answers given; one that also holds a photo or bill stays.
    const made = await o.db(async (tx) => {
      const rows = (await tx.select({ id: transactions.id }).from(transactions).innerJoin(bankLines, eq(bankLines.id, transactions.bankLineId)).where(and(eq(transactions.firmId, o.firmId), eq(transactions.source, 'statement'), eq(bankLines.statementId, st.id)))).map((t) => t.id)
      const proved = rows.length ? new Set((await tx.select({ id: entryProofs.transactionId }).from(entryProofs).where(and(inArray(entryProofs.transactionId, rows), isNotNull(entryProofs.captureId)))).map((p) => p.id)) : new Set<string>()
      return rows.filter((id) => !proved.has(id))
    })
    await removeEntriesFromBooks(o.firmId, made, 'Bank statement deleted')
    await o.db(async (tx) => {
      const lines = (await tx.select({ id: bankLines.id }).from(bankLines).where(eq(bankLines.statementId, st.id))).map((l) => l.id)
      if (!lines.length) return
      // …and its lines leave the bank reconciliation in Books.
      const inBooks = (await tx.select({ id: deBankStatementLines.id }).from(deBankStatementLines).where(and(eq(deBankStatementLines.firmId, o.firmId), inArray(deBankStatementLines.importBatch, lines.map((l) => `bl:${l}`))))).map((l) => l.id)
      if (!inBooks.length) return
      await tx.update(deVoucherEntries).set({ bankStatementLineId: null, bankDate: null, reconciledAt: null }).where(and(eq(deVoucherEntries.firmId, o.firmId), inArray(deVoucherEntries.bankStatementLineId, inBooks)))
      await tx.delete(deBankStatementLines).where(inArray(deBankStatementLines.id, inBooks))
    })
    await passed(await deleteStatement(...call(st.id)))
    if (made.length) await o.db((tx) => tx.delete(transactions).where(and(eq(transactions.firmId, o.firmId), inArray(transactions.id, made))))
  }
  await dropOpenings(o.firmId, o.clientId, found.statements.flatMap((s) => (s.accountId && s.opening != null ? [{ accountId: s.accountId, paise: Number(s.opening) }] : [])))
  for (const d of found.documents) await passed(await deleteDocument(...call(d.id)))
  const r = await deleteCapture(...call(id))
  if (r.status === 409 && /another photo or bill/.test(await r.clone().text())) throw new HttpError(409, 'This is joined with another photo or bill you sent. Delete its voucher in Vouchers instead.')
  await passed(r)
  // "SBI balance 45,000": the balance that message gave goes with it.
  if (found.cap.kind === 'text') {
    const amounts = new Set([...(found.cap.text ?? '').replace(/(\d),(?=\d)/g, '$1').matchAll(/\d+(?:\.\d+)?/g)].map((m) => Math.round(Number(m[0]) * 100)))
    const gave = await o.db(async (tx) => {
      const a = (await tx.select({ id: bankAccounts.id, paise: bankAccounts.openingBalancePaise }).from(bankAccounts).where(and(eq(bankAccounts.firmId, o.firmId), eq(bankAccounts.clientId, o.clientId), eq(bankAccounts.openingFromMessage, true)))).filter((x) => amounts.has(Math.abs(Number(x.paise))))
      if (a.length) await tx.update(bankAccounts).set({ openingBalancePaise: 0, openingDate: null, openingFromMessage: false }).where(inArray(bankAccounts.id, a.map((x) => x.id)))
      return a.map((x) => ({ accountId: x.id, paise: Number(x.paise) }))
    })
    await dropOpenings(o.firmId, o.clientId, gave)
  }
  if (lines.length) await o.db((tx) => tx.update(bankLines).set({ transactionId: null, matchState: 'unmatched' }).where(and(eq(bankLines.firmId, o.firmId), inArray(bankLines.id, lines))))
  await after(o)
}
