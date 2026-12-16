/**
 * A client's passwords for its locked PDFs. The client says one on WhatsApp ("password RAVI0101"); it is kept encrypted
 * with that client only and tried by itself on every locked PDF of that client. Never logged, never shown.
 */
import { spawn } from 'node:child_process';
import { decryptSecret, encryptSecret } from '@ledgerlens/core/crypto';
import { maskRawMessage } from '@ledgerlens/core/file-password';
import { pdfOpens } from '@ledgerlens/core/statement-pdf';
import { and, bankStatements, captures, clientDocuments, clients, eq, like, withFirm, type Tx } from '@ledgerlens/db';
import { logger } from './logger';
import { enqueue, RETRY } from './queues';

/** Passwords kept per client; the oldest goes when a new one comes. */
const KEEP = 10;
export const LOCKED_PDF = 'Password-protected PDF';

/** Each saved item is one password as the spellings to try: a single one once it has opened a file. */
function saved(enc: string[]): { enc: string; tries: string[] }[] {
  return enc.flatMap((e) => {
    try {
      return [{ enc: e, tries: JSON.parse(decryptSecret(e, process.env.ENCRYPTION_KEY!)) as string[] }];
    } catch {
      return []; // saved under another key: cannot be used any more
    }
  });
}

export async function clientFilePasswords(tx: Tx, clientId: string): Promise<string[]> {
  const [c] = await tx.select({ enc: clients.filePasswordsEnc }).from(clients).where(eq(clients.id, clientId));
  return [...new Set(saved(c?.enc ?? []).flatMap((s) => s.tries))];
}

/** Keeps a password with the client, newest first. `tries`: its likely spellings, or the one that opened a file. */
export async function rememberFilePassword(tx: Tx, clientId: string, tries: string[]): Promise<void> {
  if (!tries.length) return;
  const [c] = await tx.select({ enc: clients.filePasswordsEnc }).from(clients).where(eq(clients.id, clientId)).for('update');
  if (!c) return;
  const have = saved(c.enc);
  // Already known to be right and first in line: nothing to write.
  if (have[0] && have[0].tries.length === 1 && tries.includes(have[0].tries[0]!)) return;
  // The same password said again, or now proven: its earlier item is replaced. A proven spelling is never widened back.
  const same = have.filter((s) => s.tries.some((t) => tries.includes(t)));
  const proven = tries.length > 1 ? same.find((s) => s.tries.length === 1) : undefined;
  const item = encryptSecret(JSON.stringify(proven?.tries ?? tries), process.env.ENCRYPTION_KEY!);
  await tx.update(clients).set({ filePasswordsEnc: [item, ...have.filter((s) => !same.includes(s)).map((s) => s.enc)].slice(0, KEEP) }).where(eq(clients.id, clientId));
}

/** The first of these passwords that opens the file; null when none does. */
export async function findPdfPassword(buf: Uint8Array, tries: string[]): Promise<string | null> {
  for (const t of new Set(tries)) if (await pdfOpens(buf, t)) return t;
  return null;
}

/** An unlocked copy of the file (qpdf; the password goes by stdin, never on the command line). null when not possible. */
export async function unlockedPdf(buf: Buffer, password: string): Promise<Buffer | null> {
  const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'll-unlock-')); // readable by this user only
  try {
    const [input, output] = [join(dir, 'in.pdf'), join(dir, 'out.pdf')];
    await writeFile(input, buf, { mode: 0o600 });
    // --deterministic-id: the same locked file sent twice gives the same copy, so it is still known as a duplicate.
    const code = await new Promise<number | null>((resolve, reject) => {
      const p = spawn('qpdf', ['--password-file=-', '--decrypt', '--deterministic-id', input, output], { stdio: ['pipe', 'ignore', 'ignore'], timeout: 60_000 });
      p.on('error', reject);
      p.on('close', resolve);
      p.stdin.on('error', () => {});
      p.stdin.end(`${password}\n`);
    });
    if (code !== 0 && code !== 3) return null; // 3: done, with warnings
    const out = await readFile(output);
    return (await pdfOpens(out)) ? out : null;
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'locked PDF: no unlocked copy could be made');
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** The password that opened a file was a plain word of its caption: hidden there too, now that it is kept encrypted. */
export async function hideInCapture(tx: Tx, captureId: string, password: string): Promise<void> {
  const [c] = await tx.select({ caption: captures.caption, raw: captures.rawMessage }).from(captures).where(eq(captures.id, captureId)).for('update');
  if (!c?.caption) return;
  const word = c.caption.split(/\s+/).find((w) => w.replace(/^\W+|\W+$/g, '').toLowerCase() === password.replace(/^\W+|\W+$/g, '').toLowerCase());
  const raw = maskRawMessage(c.raw, word ? [word] : []);
  const { caption } = maskRawMessage({ caption: c.caption }, word ? [word] : []);
  if (caption !== c.caption) await tx.update(captures).set({ caption, rawMessage: raw, captionIntent: null }).where(eq(captures.id, captureId));
}

/** A password has come: the client's files that were waiting for one are read again. */
export async function retryLockedFiles(firmId: string, clientId: string): Promise<number> {
  const { statements, documents } = await withFirm(firmId, async (tx) => ({
    statements: await tx.select({ id: bankStatements.id }).from(bankStatements).where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, clientId), eq(bankStatements.parseStatus, 'needs_password'))),
    documents: await tx.update(clientDocuments).set({ status: 'uploaded', reason: null })
      .where(and(eq(clientDocuments.firmId, firmId), eq(clientDocuments.clientId, clientId), eq(clientDocuments.status, 'cant_read'), like(clientDocuments.reason, `${LOCKED_PDF}%`)))
      .returning({ id: clientDocuments.id }),
  }));
  const at = Date.now();
  for (const s of statements) await enqueue('statement-intake', { firmId, statementId: s.id }, { jobId: `stmt-${s.id}-pw-${at}`, ...RETRY });
  for (const d of documents) await enqueue('document-sort', { firmId, documentId: d.id }, { jobId: `doc-${d.id}-pw-${at}`, ...RETRY });
  return statements.length + documents.length;
}
