import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { applyMapping, ignoreReasonFor, MAX_STATEMENT_BYTES, readStatement, withLineHashes } from '@ledgerlens/core';
import { and, bankLines, bankMappings, bankStatements, clients, eq } from '@ledgerlens/db';
import { audit, enqueue, ensureBankAccount, keys, putObject } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

const meta = z.object({
  clientId: z.uuid(),
  bankName: z.string().trim().min(2).max(80),
  accountMasked: z.string().max(30).optional(),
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

/** Upload → parse with the confirmed mapping → store lines → save mapping for this bank → queue reconcile. */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('reconcile');
  const form = await req.formData();
  const file = form.get('file');
  if (!(file instanceof File)) throw new HttpError(400, 'file required');
  if (file.size > MAX_STATEMENT_BYTES) throw new HttpError(413, 'Statement is larger than 20 MB');
  const m = meta.parse(JSON.parse(String(form.get('meta') ?? '{}')));
  const buf = Buffer.from(await file.arrayBuffer());
  const { rows } = await readStatement(buf, file.name);
  const { lines, errors } = applyMapping(rows, { columnMap: m.mapping, dateFormat: m.dateFormat, headerRow: m.headerRow });
  if (!lines.length) throw new HttpError(400, `No rows could be read with this mapping${errors[0] ? ` (row ${errors[0].row}: ${errors[0].reason})` : ''}`);
  const statementId = randomUUID();
  const fileKey = keys.statement(c.firmId, statementId, file.name.replace(/[^\w.-]/g, '_'));
  await putObject(fileKey, buf, file.type || 'application/octet-stream');
  const times = lines.map((l) => l.postedAt.getTime());
  await c.db(async (tx) => {
    const [cl] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, m.clientId)));
    if (!cl) throw new HttpError(404, 'client not found');
    const [existing] = await tx.select().from(bankMappings).where(and(eq(bankMappings.firmId, c.firmId), eq(bankMappings.headerFingerprint, m.fingerprint)));
    const mappingId = existing
      ? (await tx.update(bankMappings).set({ bankName: m.bankName, columnMap: m.mapping, dateFormat: m.dateFormat, headerRow: m.headerRow }).where(eq(bankMappings.id, existing.id)).returning())[0]!.id
      : (await tx.insert(bankMappings).values({ firmId: c.firmId, bankName: m.bankName, headerFingerprint: m.fingerprint, columnMap: m.mapping, dateFormat: m.dateFormat, headerRow: m.headerRow }).returning())[0]!.id;
    const acct = await ensureBankAccount(tx, { firmId: c.firmId, clientId: m.clientId, bankName: m.bankName, accountMasked: m.accountMasked ?? null });
    await tx.insert(bankStatements).values({ id: statementId, firmId: c.firmId, clientId: m.clientId, bankName: m.bankName, accountMasked: m.accountMasked ?? null, bankAccountId: acct.id, fileKind: /\.xlsx$/i.test(file.name) ? 'xlsx' : 'csv', fileName: file.name, uploadedBy: c.user.id, periodStart: new Date(Math.min(...times)), periodEnd: new Date(Math.max(...times)), fileKey, mappingId, rowCount: lines.length });
    const hashed = withLineHashes(lines, acct.id);
    for (let i = 0; i < hashed.length; i += 1000) await tx.insert(bankLines).values(hashed.slice(i, i + 1000).map((l) => ({ ...l, firmId: c.firmId, statementId, bankAccountId: acct.id, ignoreReason: ignoreReasonFor(l.narration) }))).onConflictDoNothing();
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'statement.upload', entity: 'bank_statement', entityId: statementId, meta: { rows: lines.length, skipped: errors.length, bank: m.bankName } });
  });
  await enqueue('reconcile', { firmId: c.firmId, clientId: m.clientId, statementId }, { jobId: `recon-${statementId}` });
  return Response.json({ statementId, lines: lines.length, skipped: errors.slice(0, 20) }, { status: 201 });
});
