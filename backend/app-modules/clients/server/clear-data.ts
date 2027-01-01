import { and, bankAccounts, bankStatements, captures, clientDocuments, deClientReports, deCompanies, eq, exports, inArray, transactions, type Tx } from '@ledgerlens/db';
import { audit, deleteObjects, lockClient, logger } from '@ledgerlens/server';
import { forgetKanakku } from '@ledgerlens/server/kanakku-records';

export type ClearedCounts = { photos: number; documents: number; statements: number; bankAccounts: number; entries: number; booksCompanies: number; exports: number; files: number };

/**
 * Clears everything one client has so its data can be sent again from scratch: WhatsApp photos and files, Client
 * Documents, bank statements and their lines, bank accounts, Ledger entries (with their edits and proofs), Books
 * companies (ledgers, vouchers, payroll, stock — every de_* row cascades from the company) and exports. The client
 * itself, its WhatsApp group links and its settings stay. Saved AI reads stay too, so a file sent again is not paid
 * for twice. Runs under the client's entries lock, so no worker writes for this client while it is cleared.
 * Returns the stored file keys to delete once the transaction has committed.
 */
export async function clearClientData(tx: Tx, firmId: string, clientId: string, actorUserId: string): Promise<{ counts: ClearedCounts; fileKeys: string[] }> {
  await lockClient(tx, clientId);
  // What came from Kanakku does not come back at the next fetch; only new records do.
  await forgetKanakku(tx, clientId, 'all');
  const fileKeys: string[] = [];
  const keep = (...k: (string | null | undefined)[]) => k.forEach((x) => x && fileKeys.push(x));

  const companies = await tx.select({ id: deCompanies.id }).from(deCompanies).where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.clientId, clientId)));
  const companyIds = companies.map((c) => c.id);
  if (companyIds.length) {
    for (const r of await tx.select({ k: deClientReports.storagePath }).from(deClientReports).where(inArray(deClientReports.tallyCompanyId, companyIds))) keep(r.k);
  }
  const caps = await tx.select({ id: captures.id, a: captures.imageKey, b: captures.originalKey }).from(captures).where(and(eq(captures.firmId, firmId), eq(captures.clientId, clientId)));
  caps.forEach((c) => keep(c.a, c.b));
  const docs = await tx.select({ k: clientDocuments.fileKey }).from(clientDocuments).where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, clientId)));
  docs.forEach((d) => keep(d.k));
  const stmts = await tx.select({ k: bankStatements.fileKey }).from(bankStatements).where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, clientId)));
  stmts.forEach((s) => keep(s.k));
  const exps = await tx.select({ k: exports.fileKey }).from(exports).where(and(eq(exports.firmId, firmId), eq(exports.clientId, clientId)));
  exps.forEach((e) => keep(e.k));

  // Books first (every de_* row cascades from its company), then entries (edits, proofs and Books postings cascade),
  // then the files they came from.
  if (companyIds.length) await tx.delete(deCompanies).where(inArray(deCompanies.id, companyIds));
  const capIds = caps.map((c) => c.id);
  const byClient = await tx.delete(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId))).returning({ id: transactions.id });
  const byCapture = capIds.length ? await tx.delete(transactions).where(inArray(transactions.captureId, capIds)).returning({ id: transactions.id }) : [];
  await tx.delete(clientDocuments).where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, clientId)));
  await tx.delete(bankStatements).where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, clientId)));
  const accts = await tx.delete(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId))).returning({ id: bankAccounts.id });
  if (capIds.length) await tx.delete(captures).where(inArray(captures.id, capIds));
  await tx.delete(exports).where(and(eq(exports.firmId, firmId), eq(exports.clientId, clientId)));

  const counts: ClearedCounts = {
    photos: caps.length,
    documents: docs.length,
    statements: stmts.length,
    bankAccounts: accts.length,
    entries: byClient.length + byCapture.length,
    booksCompanies: companyIds.length,
    exports: exps.length,
    files: fileKeys.length,
  };
  await audit(tx, { firmId, actorUserId, action: 'client.clear_data', entity: 'client', entityId: clientId, meta: counts });
  return { counts, fileKeys };
}

/** Removes the cleared client's stored files; a failure is logged, never undoes the clear. */
export async function removeClearedFiles(clientId: string, fileKeys: string[]) {
  await deleteObjects([...new Set(fileKeys)]).catch((e) => logger.warn({ clientId, err: (e as Error).message }, 'client clear: files not removed'));
}
