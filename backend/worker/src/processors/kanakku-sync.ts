/**
 * Kanakku → Capnero, one business at a time (User login). Fetches what changed since the last page, page by page: a
 * page's entries, its records and the new cursor are saved in one transaction, so a run that stops halfway repeats a
 * page and never loses or doubles one. Files are fetched after the pages, each on its own.
 */
import { createHash, randomUUID } from 'node:crypto';
import { statedPasswords } from '@ledgerlens/core/file-password';
import type { KanakkuExpense, KanakkuFile } from '@ledgerlens/core/kanakku';
import { and, captures, eq, inArray, isNotNull, kanakkuConnections, kanakkuRecords, ne, sql, system, transactions, withFirm, type Tx } from '@ledgerlens/db';
import { attachProof, audit, enqueue, keys, lockClient, logger, publish, putObject, redis, RETRY, scheduleRetally } from '@ledgerlens/server';
import { rememberFilePassword } from '@ledgerlens/server/file-passwords';
import { applyPage, kanakkuRow, retryFailed, saveKanakku, type KanakkuScope } from '@ledgerlens/server/kanakku-records';
import { KANAKKU_BUSY, kanakkuBusiness, kanakkuChanges, KanakkuError, kanakkuFile, kanakkuSettings, openKey } from '@ledgerlens/server/kanakku';

const MAX_PAGES = 100;
const MAX_FILE = 20 * 1024 * 1024;
const MINUTE = 60_000;
const LOCK_MS = 10 * MINUTE;

/** Every business that is due, one job each. */
export async function kanakkuSweep() {
  if (!kanakkuSettings()) return { state: 'off' };
  const due = await system.kanakkuDue();
  for (const d of due) await enqueue('kanakku-sync', d, { jobId: `kanakku-${d.clientId}-${Math.floor(Date.now() / (5 * MINUTE))}`, attempts: 1 });
  return { businesses: due.length };
}

type Conn = typeof kanakkuConnections.$inferSelect;
const connOf = (tx: Tx, firmId: string, clientId: string) => tx.select().from(kanakkuConnections).where(and(eq(kanakkuConnections.firmId, firmId), eq(kanakkuConnections.clientId, clientId)));
const same = (c: Conn) => and(eq(kanakkuConnections.id, c.id), eq(kanakkuConnections.status, 'active'), eq(kanakkuConnections.keyEnc, c.keyEnc!));

export async function kanakkuSync(firmId: string, clientId: string) {
  if (!kanakkuSettings()) return { state: 'off' };
  const lock = `kanakku-lock:${clientId}`, token = randomUUID(), r = redis();
  if ((await r.set(lock, token, 'PX', LOCK_MS, 'NX')) !== 'OK') return { state: 'busy' };
  const hold = async () => {
    if ((await r.get(lock)) !== token) throw new Error('Another fetch took over');
    await r.pexpire(lock, LOCK_MS);
  };
  try {
    const [c] = await withFirm(firmId, (tx) => connOf(tx, firmId, clientId));
    if (!c || c.status !== 'active' || !c.keyEnc) return { state: 'nothing' };
    if (c.retryAt && c.retryAt > new Date()) return { state: 'later' };
    try {
      return await fetchAll(c, hold);
    } catch (e) {
      if (!(e instanceof KanakkuError)) throw e;
      return await wentWrong(c, e);
    }
  } finally {
    await r.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0", 1, lock, token).catch(() => undefined);
  }
}

async function fetchAll(c: Conn, hold: () => Promise<void>) {
  const { firmId, clientId } = c, s: KanakkuScope = { firmId, clientId, businessId: c.businessId };
  const key = openKey(c.keyEnc!);
  const b = await kanakkuBusiness(key);
  // The key opens one business only; another one's data never goes into these books.
  if (b.id !== c.businessId) throw new KanakkuError(401, 'other_business');
  await withFirm(firmId, (tx) => tx.update(kanakkuConnections).set({ businessName: b.name, businessGstin: b.gstin, whatsappConnected: b.whatsappConnected, updatedAt: new Date() }).where(same(c)));

  let changed = await withFirm(firmId, async (tx) => { await lockClient(tx, clientId); return retryFailed(tx, s); });
  let cursor = c.cursor, restarted = false, more = true, stopped = false;
  for (let i = 0; more && !stopped && i < MAX_PAGES; i++) {
    await hold();
    let page: Awaited<ReturnType<typeof kanakkuChanges>>;
    try {
      page = await kanakkuChanges(key, c.fromDate, cursor);
    } catch (e) {
      // Not usable any more: from the start again. What was taken is known by its id, so repeats change nothing.
      if (!(e instanceof KanakkuError && e.code === 'bad_cursor') || restarted) throw e;
      restarted = true;
      await withFirm(firmId, (tx) => tx.update(kanakkuConnections).set({ cursor: null }).where(same(c)));
      cursor = null;
      continue;
    }
    const done = await withFirm(firmId, async (tx) => {
      await lockClient(tx, clientId);
      // Disconnected, or its place moved ("Get everything again") while this page was on its way: the page is dropped.
      const [now] = await tx.select({ cursor: kanakkuConnections.cursor }).from(kanakkuConnections).where(same(c)).for('update');
      if (!now || now.cursor !== cursor) return null;
      const out = await applyPage(tx, s, page.records);
      await tx.update(kanakkuConnections).set({ cursor: page.nextCursor, updatedAt: new Date() }).where(same(c));
      return out;
    });
    if (!done) { stopped = true; break; }
    changed += done.changed;
    more = page.hasMore && page.nextCursor !== cursor;
    cursor = page.nextCursor;
  }
  // Entries are in the Ledger already, whatever happens to the files.
  if (changed) await tell(firmId, clientId);
  if (stopped) return { state: 'stopped', changed };
  const files = await fetchFiles(c, s, key, hold);
  if (files) await tell(firmId, clientId);
  await withFirm(firmId, (tx) => tx.update(kanakkuConnections).set({ lastFetchedAt: new Date(), lastError: null, retryAt: null, fails: 0, updatedAt: new Date() }).where(same(c)));
  if (more) await enqueue('kanakku-sync', { firmId, clientId }, { jobId: `kanakku-more-${clientId}-${Date.now()}`, delay: 2_000, attempts: 1 });
  if (!changed && !files) await publish(firmId, { type: 'books', clientId, posted: 0, cancelled: 0, failed: 0 }).catch(() => undefined);
  return { state: 'done', changed, files };
}

/** Books, the bank matching and open screens follow what came. */
async function tell(firmId: string, clientId: string) {
  await withFirm(firmId, (tx) => scheduleRetally(tx, firmId, clientId, null, 'kanakku'));
  await publish(firmId, { type: 'books', clientId, posted: 0, cancelled: 0, failed: 0 }).catch(() => undefined);
}

async function wentWrong(c: Conn, e: KanakkuError) {
  const set: Partial<typeof kanakkuConnections.$inferInsert> = { updatedAt: new Date() };
  let wait: number | null = null;
  if (e.status === 401) Object.assign(set, { status: 'reconnect', keyEnc: null, lastError: null, retryAt: null, fails: 0 });
  else {
    const fails = c.fails + 1;
    wait = e.retryAfterMs ?? Math.min(15 * MINUTE * 2 ** (fails - 1), 24 * 60 * MINUTE);
    Object.assign(set, {
      fails, retryAt: new Date(Date.now() + wait),
      lastError: e.code === 'business_paused' ? 'This business is paused in Kanakku. We will try again later.' : e.status === 429 ? KANAKKU_BUSY : e.status === 0 || e.status >= 500 ? 'Kanakku did not answer. We will try again by ourselves.' : 'Kanakku could not give the data. We will try again later.',
    });
  }
  await withFirm(c.firmId, (tx) => tx.update(kanakkuConnections).set(set).where(same(c)));
  // Asked to wait a minute in the middle of a long first fetch: goes on then, not a quarter of an hour later.
  if (wait !== null && e.retryAfterMs && wait < 10 * MINUTE) await enqueue('kanakku-sync', { firmId: c.firmId, clientId: c.clientId }, { jobId: `kanakku-again-${c.clientId}-${Date.now()}`, delay: wait + 1_000, attempts: 1 });
  await publish(c.firmId, { type: 'books', clientId: c.clientId, posted: 0, cancelled: 0, failed: 0 }).catch(() => undefined);
  logger.warn({ clientId: c.clientId, status: e.status, code: e.code }, 'kanakku fetch failed');
  return { state: e.status === 401 ? 'reconnect' : 'later' };
}

type Paper = { type: 'file' | 'bill_file'; id: string; name: string; caption: string | null; at: Date; size: number; mime: string | null; sha256: string | null; entryId: string | null };
type Take = Paper | 'wait' | 'none';

/** The entry a paper is the proof of: null while its record has not arrived or still waits for the user's answer. */
async function proofEntry(tx: Tx, s: KanakkuScope, made: { type: string; id: string }[]): Promise<string | 'wait' | 'none'> {
  let gone = 0;
  for (const m of made) {
    const row = await kanakkuRow(tx, s, m.type, m.id);
    if (row?.transactionId && (row.state === 'taken' || row.state === 'linked')) return row.transactionId;
    if (row?.state === 'cancelled' || row?.state === 'removed_by_user') gone++;
  }
  return gone === made.length ? 'none' : 'wait';
}

async function papers(c: Conn, s: KanakkuScope): Promise<Take[]> {
  return withFirm(c.firmId, async (tx) => {
    const mine = and(eq(kanakkuRecords.firmId, s.firmId), eq(kanakkuRecords.clientId, s.clientId), eq(kanakkuRecords.businessId, s.businessId));
    const out: Take[] = [];
    for (const row of await tx.select().from(kanakkuRecords).where(and(mine, eq(kanakkuRecords.recordType, 'file'), eq(kanakkuRecords.state, 'waiting'))).orderBy(kanakkuRecords.createdAt)) {
      const f = row.data as unknown as KanakkuFile;
      const entry = f.madeRecords.length ? await proofEntry(tx, s, f.madeRecords) : null;
      if (entry === 'none') await saveKanakku(tx, s, 'file', row.recordId, { state: 'cancelled' });
      else if (entry !== 'wait') out.push({ type: 'file', id: row.recordId, name: f.name ?? 'file', caption: f.caption, at: new Date(f.sentAt), size: f.size, mime: f.mime, sha256: f.sha256, entryId: entry });
    }
    // The bill added to an expense inside Kanakku: the proof of that expense.
    const bills = await tx.select({ data: kanakkuRecords.data, entryId: kanakkuRecords.transactionId }).from(kanakkuRecords)
      .where(and(mine, eq(kanakkuRecords.recordType, 'expense'), inArray(kanakkuRecords.state, ['taken', 'linked']), isNotNull(kanakkuRecords.transactionId), sql`${kanakkuRecords.data}->>'billFileId' is not null`,
        sql`not exists (select 1 from kanakku_records b where b.client_id = ${s.clientId} and b.business_id = ${s.businessId} and b.record_type in ('bill_file', 'file') and b.record_id = "kanakku_records"."data"->>'billFileId')`));
    for (const b of bills) {
      const x = b.data as unknown as KanakkuExpense;
      out.push({ type: 'bill_file', id: x.billFileId!, name: `Bill of expense ${x.id}`, caption: null, at: new Date(`${x.date}T12:00:00+05:30`), size: 0, mime: null, sha256: null, entryId: b.entryId });
    }
    return out;
  });
}

const MIMES: [RegExp, string][] = [[/^ffd8ff/, 'image/jpeg'], [/^89504e47/, 'image/png'], [/^52494646.{8}57454250/, 'image/webp'], [/^25504446/, 'application/pdf'], [/^.{8}66747970(6865|6d69)/, 'image/heic']];
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf', 'text/csv': 'csv', 'application/zip': 'zip', 'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx' };

async function fetchFiles(c: Conn, s: KanakkuScope, key: string, hold: () => Promise<void>): Promise<number> {
  let taken = 0;
  for (const p of await papers(c, s)) {
    if (typeof p === 'string') continue;
    await hold();
    const fail = (why: string) => withFirm(c.firmId, (tx) => saveKanakku(tx, s, p.type, p.id, { state: 'failed', error: `File ${p.name}: ${why}` }));
    if (p.size > MAX_FILE) { await fail(`it is larger than ${MAX_FILE / 1048576} MB`); continue; }
    let buf: Buffer;
    try {
      buf = await kanakkuFile(key, p.id);
    } catch (e) {
      if (!(e instanceof KanakkuError && e.status === 404)) throw e;
      await fail('it is no longer in Kanakku. Send it on the Send page');
      continue;
    }
    const sha = createHash('sha256').update(buf).digest('hex');
    // Cut short on the way: nothing is kept, and the next fetch asks for it again.
    if (p.sha256 && p.sha256.toLowerCase() !== sha) {
      await withFirm(c.firmId, (tx) => saveKanakku(tx, s, p.type, p.id, { state: 'waiting', error: `File ${p.name} did not arrive whole. It will be fetched again` }));
      continue;
    }
    if (!buf.length || buf.length > MAX_FILE) { await fail(buf.length ? `it is larger than ${MAX_FILE / 1048576} MB` : 'it is empty'); continue; }
    if (await takePaper(c, s, p, buf, sha)) taken++;
  }
  return taken;
}

async function takePaper(c: Conn, s: KanakkuScope, p: Paper, buf: Buffer, sha: string): Promise<boolean> {
  const { firmId, clientId } = c, id = randomUUID();
  const head = buf.subarray(0, 16).toString('hex');
  const mime = p.mime ?? MIMES.find(([re]) => re.test(head))?.[1] ?? 'application/octet-stream', isImage = mime.startsWith('image/');
  const ext = EXT[mime] ?? ((p.name.includes('.') ? p.name.split('.').pop()! : '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin');
  const key = keys.original(firmId, clientId, p.at, id, ext).replace(/\.orig\./, '.upload.');
  await putObject(key, buf, mime);
  const said = statedPasswords(p.caption ?? '');
  const read = await withFirm(firmId, async (tx) => {
    await lockClient(tx, clientId);
    const [now] = await tx.select({ id: kanakkuConnections.id }).from(kanakkuConnections).where(same(c));
    const row = await kanakkuRow(tx, s, p.type, p.id);
    if (!now || row?.captureId || (row && row.state !== 'waiting') || (p.type === 'file' && !row)) return null;
    const data = { ...(row?.data ?? {}), sha256: sha };
    if (p.entryId) {
      const [t] = await tx.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.id, p.entryId), ne(transactions.reviewState, 'rejected')));
      if (!t) return null;
      // The same picture came as a file and as the expense's bill: one proof.
      const [had] = await tx.select({ captureId: kanakkuRecords.captureId }).from(kanakkuRecords)
        .where(and(eq(kanakkuRecords.clientId, clientId), isNotNull(kanakkuRecords.captureId), sql`${kanakkuRecords.data}->>'sha256' = ${sha}`)).limit(1);
      if (had) {
        await attachProof(tx, { firmId, entryId: t.id, captureId: had.captureId!, kind: 'bill' });
        await saveKanakku(tx, s, p.type, p.id, { state: 'taken', data, captureId: had.captureId });
        return { entry: true };
      }
    }
    await tx.insert(captures).values({
      id, firmId, clientId, clientGroupId: null, waMessageId: `KANAKKU-${id}`, senderName: 'From Kanakku', messageTs: p.at, caption: p.caption ? said.masked : null,
      kind: isImage ? 'image' : 'document', documentName: isImage ? null : p.name, documentMime: isImage ? null : mime, mime, bytes: buf.length,
      ...(p.entryId ? { originalKey: key } : {}), rawMessage: { upload: { key, mime, name: p.name } }, status: p.entryId ? 'extracted' : 'received',
    });
    for (const w of said.passwords) await rememberFilePassword(tx, clientId, w);
    if (p.entryId) await attachProof(tx, { firmId, entryId: p.entryId, captureId: id, kind: 'bill' });
    await saveKanakku(tx, s, p.type, p.id, { state: 'taken', data, captureId: id });
    await audit(tx, { firmId, action: 'capture.kanakku', entity: 'capture', entityId: id, meta: { clientId, bytes: buf.length, mime, proof: !!p.entryId } });
    return { entry: !!p.entryId };
  });
  if (!read) return false;
  // Read like any file from the Send page; a proof of an entry already made is only kept.
  if (!read.entry) await enqueue('ingest-media', { firmId, captureId: id }, { jobId: `ingest-${id}`, ...RETRY });
  return true;
}
