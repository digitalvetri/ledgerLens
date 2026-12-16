/** A client's password, said once on WhatsApp, opens its locked PDFs by itself (real Postgres, Redis, S3; no paid AI). */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bankStatements, captures, clientDocuments, clients, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { getObject, keys, putObject } from '@ledgerlens/server';
import { clientFilePasswords, rememberFilePassword, retryLockedFiles } from '@ledgerlens/server/file-passwords';
import { pdfOpens } from '@ledgerlens/core/statement-pdf';
import { ingestMedia } from './processors/ingest';
import { parseTextCapture } from './processors/parse-text';
import { sortDocument } from './processors/documents';
import { statementIntake } from './processors/statement-intake';

const LOCKED = readFileSync(fileURLToPath(new URL('../../core/fixtures/statements/pdf/axis-locked.pdf', import.meta.url)));
const PASSWORD = 'kovai123';
let firmId = '';
beforeAll(async () => { ({ firmId } = await makeFirm()); });
afterAll(() => closeAppDb());

const db = <T>(f: Parameters<typeof withFirm<T>>[1]) => withFirm(firmId, f);
const passwords = (clientId: string) => db((tx) => clientFilePasswords(tx, clientId));
async function send(g: Awaited<ReturnType<typeof makeGroup>>, caption: string | null, name = 'scan001.pdf') {
  const [c] = await db((tx) => tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: randomUUID(), kind: 'document', documentName: name, documentMime: 'application/pdf', messageTs: new Date(), rawMessage: { message: { documentMessage: { caption } } }, caption, status: 'received' }).returning({ id: captures.id }));
  return { captureId: c!.id, out: (await ingestMedia(firmId, c!.id, { download: async () => ({ base64: LOCKED.toString('base64'), mimetype: 'application/pdf' }) })) as { statementId?: string } };
}

it('the password of one file opens the next one, for that client only', async () => {
  const g = await makeGroup(firmId, { clientName: 'Password Client' });
  const a = await send(g, 'statement kovai123');
  expect(await passwords(g.clientId)).toEqual([PASSWORD]);
  const [c] = await db((tx) => tx.select().from(captures).where(eq(captures.id, a.captureId)));
  expect(JSON.stringify(c)).not.toContain(PASSWORD);

  const b = await send(g, null);
  const [s] = await db((tx) => tx.select().from(bankStatements).where(eq(bankStatements.id, b.out.statementId!)));
  expect(await pdfOpens(await getObject(s!.fileKey))).toBe(true);
  expect((await statementIntake(firmId, s!.id)).status).not.toBe('needs_password');

  const other = await makeGroup(firmId, { clientName: 'Another Client', name: 'other' });
  expect(await passwords(other.clientId)).toEqual([]);
  expect((await statementIntake(firmId, (await send(other, null)).out.statementId!)).status).toBe('needs_password');
});

it('files already waiting are read once the password comes', async () => {
  const g = await makeGroup(firmId, { clientName: 'Waiting Client', name: 'waiting' });
  const { out } = await send(g, null);
  expect((await statementIntake(firmId, out.statementId!)).status).toBe('needs_password');
  const id = randomUUID();
  const fileKey = keys.document(firmId, g.clientId, id, 'papers.pdf');
  await putObject(fileKey, LOCKED, 'application/pdf');
  await db((tx) => tx.insert(clientDocuments).values({ id, firmId, clientId: g.clientId, fileName: 'papers.pdf', mime: 'application/pdf', bytes: LOCKED.length, fileKey, sha256: 'x', status: 'uploaded' }));
  expect((await sortDocument(firmId, id)).status).toBe('cant_read');

  await db((tx) => rememberFilePassword(tx, g.clientId, ['KOVAI123', PASSWORD]));
  expect(await retryLockedFiles(firmId, g.clientId)).toBe(2);
  expect((await statementIntake(firmId, out.statementId!)).status).not.toBe('needs_password');
  expect((await sortDocument(firmId, id)).status).not.toBe('cant_read');
  expect(await pdfOpens(await getObject(fileKey))).toBe(true);
  expect(await passwords(g.clientId)).toEqual([PASSWORD]); // the spelling that worked
  const [row] = await db((tx) => tx.select().from(clients).where(eq(clients.id, g.clientId)));
  expect(JSON.stringify(row)).not.toContain(PASSWORD);
});

it('a message that is only the password makes no entry', async () => {
  const g = await makeGroup(firmId, { clientName: 'Text Client', name: 'text' });
  for (const textBody of ['Password ••••', 'statement password is ••••']) {
    const [c] = await db((tx) => tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: randomUUID(), kind: 'text', textBody, messageTs: new Date(), rawMessage: {}, status: 'queued' }).returning({ id: captures.id }));
    expect((await parseTextCapture(firmId, c!.id)).status).not.toBe('entry');
  }
});
