import { z } from 'zod';
import { applyMapping, readStatement } from '@ledgerlens/core';
import { and, bankMappings, bankStatements, eq } from '@ledgerlens/db';
import { audit, getObject } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { loadStatement, requeueIntake } from '../../shared';

const body = z.object({
  bankName: z.string().trim().min(2).max(80),
  headerRow: z.number().int().min(1),
  dateFormat: z.string().min(4),
  fingerprint: z.string().min(4),
  mapping: z.object({
    date: z.string().min(1),
    narration: z.string().min(1),
    ref: z.string().nullable().optional(),
    debit: z.string().nullable().optional(),
    credit: z.string().nullable().optional(),
    amount: z.string().nullable().optional(),
    drcr: z.string().nullable().optional(),
    balance: z.string().nullable().optional(),
  }),
});

type Ctx = { params: Promise<{ id: string }> };

/** "Map columns": save the column mapping for this bank's layout (used for every later file with the same header), then re-read. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('reconcile');
  const m = body.parse(await req.json());
  if (!m.mapping.debit && !m.mapping.credit && !m.mapping.amount) throw new HttpError(400, 'Choose the Money out / Money in columns (or a single amount column)');
  const s = await c.db((tx) => loadStatement(tx, c.firmId, id));
  if (s.fileKind && s.fileKind !== 'csv' && s.fileKind !== 'xlsx') throw new HttpError(400, 'Only CSV and XLSX files use a column mapping');

  // Check the mapping reads rows before saving it, so a wrong choice is caught here and not in the background.
  const { rows } = await readStatement(await getObject(s.fileKey), s.fileName ?? 'statement.csv');
  const { lines, errors } = applyMapping(rows, { columnMap: m.mapping, dateFormat: m.dateFormat, headerRow: m.headerRow, tz: c.firm.settings.timezone ?? 'Asia/Kolkata' });
  if (!lines.length) throw new HttpError(400, `No rows could be read with this mapping${errors[0] ? ` (row ${errors[0].row}: ${errors[0].reason})` : ''}`);

  await c.db(async (tx) => {
    const [existing] = await tx.select({ id: bankMappings.id }).from(bankMappings).where(and(eq(bankMappings.firmId, c.firmId), eq(bankMappings.headerFingerprint, m.fingerprint)));
    const mappingId = existing
      ? (await tx.update(bankMappings).set({ bankName: m.bankName, columnMap: m.mapping, dateFormat: m.dateFormat, headerRow: m.headerRow }).where(eq(bankMappings.id, existing.id)).returning({ id: bankMappings.id }))[0]!.id
      : (await tx.insert(bankMappings).values({ firmId: c.firmId, bankName: m.bankName, headerFingerprint: m.fingerprint, columnMap: m.mapping, dateFormat: m.dateFormat, headerRow: m.headerRow }).returning({ id: bankMappings.id }))[0]!.id;
    await tx.update(bankStatements).set({ mappingId, bankName: m.bankName, parseStatus: 'queued', parseError: null }).where(eq(bankStatements.id, s.id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'statement.mapping', entity: 'bank_statement', entityId: s.id, meta: { mappingId, bankName: m.bankName, rows: lines.length, skipped: errors.length } });
  });
  await requeueIntake(c.firmId, id);
  return Response.json({ ok: true, rows: lines.length, skipped: errors.length });
});
