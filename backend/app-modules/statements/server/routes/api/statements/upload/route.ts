import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { and, bankStatements, clients, eq } from '@ledgerlens/db';
import { audit, enqueue, keys, putObject, RETRY } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';
import { loadClientBankAccount, MAX_UPLOAD_BYTES, mimeOf, safeName, STATEMENT_EXT } from '../shared';

const MAX_FILES = 50;

/**
 * Manual upload of one or many statement files (multipart: `files`[], `clientId`, optional `bankAccountId`).
 * Each file is stored as-is and queued for statement-intake, which works out the format, bank and account.
 */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('reconcile');
  const form = await req.formData();
  const clientId = z.uuid().parse(form.get('clientId'));
  const rawAccount = form.get('bankAccountId');
  const bankAccountId = rawAccount && rawAccount !== 'auto' ? z.uuid().parse(rawAccount) : null;
  const files = form.getAll('files').filter((f): f is File => f instanceof File);
  if (!files.length) throw new HttpError(400, 'Choose at least one statement file');
  if (files.length > MAX_FILES) throw new HttpError(400, `Upload at most ${MAX_FILES} files at a time`);
  for (const f of files) {
    if (!STATEMENT_EXT.test(f.name)) throw new HttpError(400, `${f.name}: use a PDF, CSV, XLSX or a photo (JPG/PNG)`);
    if (f.size === 0) throw new HttpError(400, `${f.name} is empty`);
    if (f.size > MAX_UPLOAD_BYTES) throw new HttpError(413, `${f.name} is larger than 20 MB`);
  }

  const account = await c.db(async (tx) => {
    const [cl] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, clientId)));
    if (!cl) throw new HttpError(404, 'Client not found');
    return bankAccountId ? loadClientBankAccount(tx, c.firmId, clientId, bankAccountId) : null;
  });

  const stored: { id: string; fileName: string; fileKey: string }[] = [];
  for (const f of files) {
    const id = randomUUID();
    const fileKey = keys.statement(c.firmId, id, safeName(f.name));
    await putObject(fileKey, Buffer.from(await f.arrayBuffer()), f.type || mimeOf(f.name));
    stored.push({ id, fileName: f.name.slice(0, 200), fileKey });
  }

  await c.db(async (tx) => {
    await tx.insert(bankStatements).values(
      stored.map((s) => ({
        id: s.id,
        firmId: c.firmId,
        clientId,
        bankName: account?.bankName ?? 'Unknown bank',
        accountMasked: account?.accountMasked ?? null,
        bankAccountId: account?.id ?? null,
        fileKey: s.fileKey,
        fileName: s.fileName,
        source: 'upload' as const,
        parseStatus: 'queued' as const,
        status: 'uploaded',
        uploadedBy: c.user.id,
      })),
    );
    for (const s of stored)
      await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'statement.upload', entity: 'bank_statement', entityId: s.id, meta: { clientId, fileName: s.fileName, bankAccountId: account?.id ?? null } });
  });
  for (const s of stored) await enqueue('statement-intake', { firmId: c.firmId, statementId: s.id }, { jobId: `stmt-${s.id}`, ...RETRY });
  return Response.json({ ids: stored.map((s) => s.id) }, { status: 201 });
});
