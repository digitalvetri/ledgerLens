/**
 * The client's own creditors / debtors list (a Documents file sorted as Supplier / Customer outstanding), read for
 * Books → Payables / Receivables: each party's amount "as per the client's list" next to the Books balance, so a
 * difference shows in Books itself. Read-only: nothing in Books changes. Only spreadsheets (Excel / CSV) are read.
 */
import { and, clientDocuments, deCompanies, desc, eq, inArray, withFirm } from '@ledgerlens/db';
import { getObject } from '@ledgerlens/server';
import { readSheets } from '@ledgerlens/core/statement';
import { readOpeningBalances } from '@ledgerlens/core/trial-balance';

export interface ClientList {
  documentId: string;
  fileName: string;
  /** the date the list is "as on" (from the sheet, else from the sorting note), YYYY-MM-DD */
  asOf: string | null;
  /** + owed (payable: we owe them; receivable: they owe us), − an advance */
  rows: { name: string; paise: number }[];
}

export async function clientListFor(firmId: string, companyId: string, side: 'receivable' | 'payable'): Promise<ClientList | null> {
  const docType = side === 'payable' ? 'creditors_outstanding' : 'debtors_outstanding';
  const docs = await withFirm(firmId, async (tx) => {
    const [co] = await tx.select({ clientId: deCompanies.clientId }).from(deCompanies).where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.id, companyId)));
    if (!co?.clientId) return [];
    return tx
      .select()
      .from(clientDocuments)
      .where(and(eq(clientDocuments.clientId, co.clientId), eq(clientDocuments.docType, docType), inArray(clientDocuments.status, ['sorted', 'checked'])))
      .orderBy(desc(clientDocuments.createdAt))
      .limit(5);
  });
  for (const doc of docs) {
    if (!/\.(xlsx|csv)$/i.test(doc.fileName)) continue;
    try {
      const sheets = await readSheets(await getObject(doc.fileKey), doc.fileName);
      const read = sheets.map((s) => readOpeningBalances(s.rows, { defaultGroup: side === 'payable' ? 'Sundry Creditors' : 'Sundry Debtors' })).find((r) => r.rows.length);
      if (!read) continue;
      const fromNote = /as on (\d{4}-\d{2}-\d{2})/.exec(doc.result?.note ?? '')?.[1] ?? null;
      return {
        documentId: doc.id,
        fileName: doc.fileName,
        asOf: read.asOf ?? fromNote,
        // signed the way the report signs it: what is owed is +, an advance (the other side) is −
        rows: read.rows.map((r) => ({ name: r.ledger, paise: r.type === (side === 'payable' ? 'cr' : 'dr') ? r.paise : -r.paise })),
      };
    } catch {
      continue; // unreadable: try the next (older) list
    }
  }
  return null;
}
