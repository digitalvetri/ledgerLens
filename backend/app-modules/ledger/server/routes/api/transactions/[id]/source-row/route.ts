import { readSheets } from '@ledgerlens/core';
import { registerRows } from '@ledgerlens/core/register-row';
import { and, clientDocuments, eq, transactions } from '@ledgerlens/db';
import { getObject, logger } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { isSheetFile } from '../../../../../transactions';

const UUID = /^[0-9a-f-]{36}$/i;
/** The last files opened: the entries of one register are gone through one after the other. */
const opened = new Map<string, Awaited<ReturnType<typeof readSheets>>>();

/** The Excel / CSV row an entry came from, shown in Review where a photo would be. */
export const GET = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!UUID.test(id)) throw new HttpError(404, 'not found');
  const c = await apiFirm('read');
  const [t] = await c.db((tx) =>
    tx.select({ no: transactions.billNo, at: transactions.txnAt, paise: transactions.amountPaise, flags: transactions.validationFlags, key: clientDocuments.fileKey, name: clientDocuments.fileName, mime: clientDocuments.mime })
      .from(transactions).innerJoin(clientDocuments, and(eq(clientDocuments.id, transactions.documentId), eq(clientDocuments.firmId, c.firmId)))
      .where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, id))));
  if (!t || !isSheetFile(t.name, t.mime)) throw new HttpError(404, 'not found');
  let sheets = opened.get(t.key);
  if (!sheets) {
    try { sheets = await readSheets(await getObject(t.key), t.name); }
    catch (e) { logger.warn({ transactionId: id, err: (e as Error).message }, 'source row: file not opened'); throw new HttpError(422, 'The file could not be opened.'); }
    opened.set(t.key, sheets);
    if (opened.size > 2) opened.delete(opened.keys().next().value!);
  }
  const date = t.at ? new Date(t.at.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10) : null;
  return Response.json({ fileName: t.name, rows: registerRows(sheets, { no: t.no, date, paise: t.paise }, t.flags) });
});
