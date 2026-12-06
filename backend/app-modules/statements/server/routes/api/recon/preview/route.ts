import { detectDateFormat, findHeaderRow, headerFingerprint, MAX_STATEMENT_BYTES, readStatement, STATEMENT_DATE_FORMATS, suggestMapping } from '@ledgerlens/core';
import { and, bankMappings, desc, eq } from '@ledgerlens/db';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

/** Column-mapping preview (§14.9): first rows, header guess, saved mapping for this header fingerprint. */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('reconcile');
  const form = await req.formData();
  const file = form.get('file');
  if (!(file instanceof File)) throw new HttpError(400, 'file required');
  if (file.size > MAX_STATEMENT_BYTES) throw new HttpError(413, 'Statement is larger than 10 MB');
  if (!/\.(csv|xlsx)$/i.test(file.name)) throw new HttpError(400, 'Upload a CSV or XLSX statement (PDF support is coming)');
  const { rows } = await readStatement(Buffer.from(await file.arrayBuffer()), file.name);
  const headerRow = findHeaderRow(rows);
  const headers = rows[headerRow - 1] ?? [];
  const fingerprint = headerFingerprint(headers);
  const [saved] = await c.db((tx) => tx.select().from(bankMappings).where(and(eq(bankMappings.firmId, c.firmId), eq(bankMappings.headerFingerprint, fingerprint))).orderBy(desc(bankMappings.updatedAt)).limit(1));
  const suggested = saved?.columnMap ?? suggestMapping(headers);
  const dateCol = headers.indexOf(suggested.date);
  return Response.json({
    headerRow,
    headers,
    preview: rows.slice(headerRow, headerRow + 10),
    totalRows: Math.max(0, rows.length - headerRow),
    fingerprint,
    mapping: suggested,
    dateFormat: saved?.dateFormat ?? (dateCol >= 0 ? detectDateFormat(rows.slice(headerRow, headerRow + 30).map((r) => r[dateCol] ?? '')) : null),
    bankName: saved?.bankName ?? null,
    savedMapping: !!saved,
    dateFormats: STATEMENT_DATE_FORMATS,
  });
});
