import 'server-only';
import { and, bankAccounts, bankStatements, eq, type Tx } from '@ledgerlens/db';
import { enqueue, RETRY } from '@ledgerlens/server';
import { HttpError } from '../../../../../shared/server/context';

/** Statement files may be CSV/XLSX exports, text or scanned PDFs, or photos of a passbook/statement. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const STATEMENT_EXT = /\.(csv|xlsx|pdf|png|jpe?g|webp)$/i;
export const MIME_BY_EXT: Record<string, string> = {
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};
export const mimeOf = (name: string) => MIME_BY_EXT[name.toLowerCase().split('.').pop() ?? ''] ?? 'application/octet-stream';
export const safeName = (name: string) => name.replace(/[^\w.-]/g, '_').slice(-120) || 'statement';

/** The statement, scoped to the firm (RLS plus an explicit firm check). 404 otherwise. */
export async function loadStatement(tx: Tx, firmId: string, id: string) {
  const [s] = await tx.select().from(bankStatements).where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.id, id)));
  if (!s) throw new HttpError(404, 'Statement not found');
  return s;
}

/** A bank (not cash) account of this client, or 400. */
export async function loadClientBankAccount(tx: Tx, firmId: string, clientId: string, accountId: string) {
  const [a] = await tx
    .select()
    .from(bankAccounts)
    .where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId), eq(bankAccounts.id, accountId), eq(bankAccounts.kind, 'bank')));
  if (!a) throw new HttpError(400, 'That bank account does not belong to this client');
  return a;
}

/** Puts the statement back on the intake queue (a fresh job id each time so a finished job never blocks a retry). */
export const requeueIntake = (firmId: string, statementId: string) =>
  enqueue('statement-intake', { firmId, statementId }, { jobId: `stmt-${statementId}-r${Date.now()}`, ...RETRY });

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
