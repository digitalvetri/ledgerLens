import 'server-only'
import { and, bankLines, deBankStatementLines, deCapturePostings, deCompanies, deVoucherEntries, deVouchers, eq, isNull, notInArray, or, sql, transactions } from '@ledgerlens/db'
import { HttpError, type FirmContext } from '../../shared/server/context'
import { editTransaction, reviewTransaction } from '../../ledger/server/txn-actions'
import { syncClientToBooks } from './autoBooks'

/**
 * Banking → Statement → "Remark": a person says in a few words what an unmatched bank line was. The words go on the
 * line's own entry (the bank's, or the screenshot waiting in Review for it), the entry is approved, and its voucher is
 * posted and matched to the line at once: the same as answering a question in a User login.
 */
export async function remarkBankLine(c: FirmContext, companyId: string, lineId: string, remark: string): Promise<{ matched: boolean; voucher: string | null; message: string | null }> {
  const { clientId, t } = await c.db(async (tx) => {
    const [l] = await tx.select({ status: deBankStatementLines.status, batch: deBankStatementLines.importBatch, clientId: deCompanies.clientId })
      .from(deBankStatementLines).innerJoin(deCompanies, eq(deCompanies.id, deBankStatementLines.tallyCompanyId))
      .where(and(eq(deBankStatementLines.firmId, c.firmId), eq(deBankStatementLines.tallyCompanyId, companyId), eq(deBankStatementLines.id, lineId), isNull(deBankStatementLines.deletedAt), isNull(deCompanies.deletedAt)))
    if (!l) throw new HttpError(404, 'Statement line not found.')
    if (l.status === 'matched') throw new HttpError(409, 'This line is already matched.')
    const id = l.batch?.startsWith('bl:') ? l.batch.slice(3) : null
    const rows = id && l.clientId
      ? await tx.select({ id: transactions.id, state: transactions.reviewState, source: transactions.source }).from(transactions)
        .where(and(eq(transactions.firmId, c.firmId), eq(transactions.clientId, l.clientId), notInArray(transactions.reviewState, ['rejected', 'duplicate']),
          or(eq(transactions.bankLineId, id), eq(transactions.id, sql`(select b.transaction_id from ${bankLines} b where b.id = ${id}::uuid and b.firm_id = ${c.firmId}::uuid)`))))
      : []
    // A screenshot found for the line is the entry; the bank's own is used only when there is none.
    const proofs = rows.filter((r) => r.source !== 'statement')
    const pick = proofs.length ? proofs : rows
    if (!pick.length) throw new HttpError(409, 'This line has no entry to write the remark on. Use Match, or add the voucher in Vouchers.')
    if (pick.length > 1) throw new HttpError(409, 'More than one entry belongs to this line. Settle them in Review.')
    return { clientId: l.clientId!, t: pick[0]! }
  })

  await editTransaction(c, t.id, t.source === 'statement' ? { remarks: remark } : { narration: remark, remarks: remark })
  if (t.source === 'statement' || t.state === 'needs_review') await reviewTransaction(c, t.id, { action: 'approve', note: 'Remark on the bank line' })
  // Tried before and not posted: tried again with the new words.
  await c.db((tx) => tx.delete(deCapturePostings).where(and(eq(deCapturePostings.firmId, c.firmId), eq(deCapturePostings.transactionId, t.id), eq(deCapturePostings.status, 'failed'))))
  await syncClientToBooks(c.firmId, clientId)

  return c.db(async (tx) => {
    const [v] = await tx.select({ no: deVouchers.voucherNumber }).from(deVoucherEntries).innerJoin(deVouchers, eq(deVouchers.id, deVoucherEntries.voucherId))
      .where(and(eq(deVoucherEntries.firmId, c.firmId), eq(deVoucherEntries.bankStatementLineId, lineId)))
    if (v) return { matched: true, voucher: v.no, message: null }
    const [p] = await tx.select({ error: deCapturePostings.error }).from(deCapturePostings).where(and(eq(deCapturePostings.firmId, c.firmId), eq(deCapturePostings.transactionId, t.id), eq(deCapturePostings.status, 'failed')))
    return { matched: false, voucher: null, message: p?.error ?? 'The remark is saved, but the line is not matched yet.' }
  })
}
