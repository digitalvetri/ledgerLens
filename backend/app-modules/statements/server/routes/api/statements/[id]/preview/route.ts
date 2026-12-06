import { detectDateFormat, findHeaderRow, headerFingerprint, readStatement, STATEMENT_DATE_FORMATS, suggestMapping } from '@ledgerlens/core';
import { and, bankMappings, desc, eq } from '@ledgerlens/db';
import { getObject } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { loadStatement } from '../../shared';

type Ctx = { params: Promise<{ id: string }> };

/** Rows of a stored CSV/XLSX statement for the "Map columns" dialog: header guess, first rows, suggested or saved mapping. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('read');
  const s = await c.db((tx) => loadStatement(tx, c.firmId, id));
  const name = s.fileName ?? (s.fileKind === 'xlsx' ? 'statement.xlsx' : 'statement.csv');
  if ((s.fileKind && s.fileKind !== 'csv' && s.fileKind !== 'xlsx') || /\.(pdf|png|jpe?g|webp)$/i.test(name)) throw new HttpError(400, 'Only CSV and XLSX files use a column mapping');
  const { rows } = await readStatement(await getObject(s.fileKey), /\.(csv|xlsx)$/i.test(name) ? name : `${name}.${s.fileKind ?? 'csv'}`);
  const headerRow = findHeaderRow(rows);
  const headers = (rows[headerRow - 1] ?? []).map((h) => h.trim());
  const fingerprint = headerFingerprint(headers);
  const [saved] = await c.db((tx) => tx.select().from(bankMappings).where(and(eq(bankMappings.firmId, c.firmId), eq(bankMappings.headerFingerprint, fingerprint))).orderBy(desc(bankMappings.updatedAt)).limit(1));
  const mapping = saved?.columnMap ?? suggestMapping(headers);
  const dateCol = headers.indexOf(mapping.date);
  return Response.json({
    headerRow,
    headers,
    preview: rows.slice(headerRow, headerRow + 10),
    totalRows: Math.max(0, rows.length - headerRow),
    fingerprint,
    mapping,
    dateFormat: saved?.dateFormat ?? (dateCol >= 0 ? detectDateFormat(rows.slice(headerRow, headerRow + 30).map((r) => r[dateCol] ?? '')) : null),
    bankName: saved?.bankName ?? (s.bankName !== 'Unknown bank' ? s.bankName : null),
    savedMapping: !!saved,
    dateFormats: STATEMENT_DATE_FORMATS,
  });
});
