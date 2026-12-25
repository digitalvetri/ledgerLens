import 'server-only'
import { and, bankLines, deBankStatementLines, deVoucherEntries, entryProofs, eq, inArray, isNotNull, transactions, withFirm } from '@ledgerlens/db'
import { removeEntriesFromBooks } from './autoBooks'

/**
 * A bank statement is about to be deleted (either login): the entries only it made leave Books with their vouchers, and
 * its lines leave the bank reconciliation. An entry that also holds a photo or bill stays: that proof is still there.
 * Runs first, so a voucher that cannot be cancelled (a locked period) stops the delete. Returns the entries to delete.
 */
export async function takeStatementFromBooks(firmId: string, statementId: string): Promise<{ entries: string[]; cancelled: number }> {
  const { entries, lines } = await withFirm(firmId, async (tx) => {
    const rows = (await tx.select({ id: transactions.id }).from(transactions).innerJoin(bankLines, eq(bankLines.id, transactions.bankLineId)).where(and(eq(transactions.firmId, firmId), eq(transactions.source, 'statement'), eq(bankLines.statementId, statementId)))).map((t) => t.id)
    const proved = rows.length ? new Set((await tx.select({ id: entryProofs.transactionId }).from(entryProofs).where(and(inArray(entryProofs.transactionId, rows), isNotNull(entryProofs.captureId)))).map((p) => p.id)) : new Set<string>()
    return { entries: rows.filter((id) => !proved.has(id)), lines: (await tx.select({ id: bankLines.id }).from(bankLines).where(eq(bankLines.statementId, statementId))).map((l) => l.id) }
  })
  const cancelled = await removeEntriesFromBooks(firmId, entries, 'Bank statement deleted')
  if (lines.length) await withFirm(firmId, async (tx) => {
    const inBooks = (await tx.select({ id: deBankStatementLines.id }).from(deBankStatementLines).where(and(eq(deBankStatementLines.firmId, firmId), inArray(deBankStatementLines.importBatch, lines.map((l) => `bl:${l}`))))).map((l) => l.id)
    if (!inBooks.length) return
    await tx.update(deVoucherEntries).set({ bankStatementLineId: null, bankDate: null, reconciledAt: null }).where(and(eq(deVoucherEntries.firmId, firmId), inArray(deVoucherEntries.bankStatementLineId, inBooks)))
    await tx.delete(deBankStatementLines).where(inArray(deBankStatementLines.id, inBooks))
  })
  return { entries, cancelled }
}
