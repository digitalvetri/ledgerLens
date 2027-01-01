import 'server-only';
import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { documentClass } from '@ledgerlens/core/evolution';
import { maskRawMessage, statedPasswords } from '@ledgerlens/core/file-password';
import { and, asc, captures, clients, desc, documentReads, eq, isNull, sql, type DocumentResult, type Tx } from '@ledgerlens/db';
import { audit, enqueue, keys, publish, putObject, RETRY } from '@ledgerlens/server';
import { rememberFilePassword, retryLockedFiles } from '@ledgerlens/server/file-passwords';
import { clearClientData, removeClearedFiles } from '../../clients/server/clear-data';
import { sheetsNotRead } from '../../clients/shared/document-stage';
import { apiFirm, HttpError, requireFirm, type FirmContext } from '../../shared/server/context';
import type { Action } from '../../shared/server/rbac';
import { kanakkuGate } from './kanakku';

/**
 * User login: a business keeping its own books with no accounting firm. Behind it is a firm of kind
 * 'user' with exactly one client (the business). The owner sees only the /my screens; everything they send
 * goes through the same pipeline as a WhatsApp message (caption first, then the file).
 */
export type OwnerContext = FirmContext & { clientId: string; clientName: string };

export async function ownerClient(tx: Tx, firmId: string): Promise<{ id: string; name: string } | null> {
  const [cl] = await tx
    .select({ id: clients.id, name: clients.name })
    .from(clients)
    .where(and(eq(clients.firmId, firmId), isNull(clients.archivedAt)))
    .orderBy(asc(clients.createdAt))
    .limit(1);
  return cl ?? null;
}

async function withClient(c: FirmContext): Promise<OwnerContext | null> {
  const cl = await c.db((tx) => ownerClient(tx, c.firmId));
  return cl ? Object.assign(c, { clientId: cl.id, clientName: cl.name }) : null;
}

/** For /my pages: only a User login; a firm login goes back to its own screens. */
export async function requireOwner(path = '/my', gate = true): Promise<OwnerContext> {
  const c = await requireFirm('read', path);
  if (c.firm.kind !== 'user') redirect('/dashboard');
  const o = await withClient(c);
  if (!o) throw new Error('business has no client');
  // Until Kanakku is connected, only the Connect screen (and Sign out) opens.
  if (gate && (await kanakkuGate(o))) redirect('/my/start');
  return o;
}

/** For /api/my routes: 404 for anyone who is not a User login. */
export async function apiOwner(action: Action = 'read'): Promise<OwnerContext> {
  const c = await apiFirm(action);
  if (c.firm.kind !== 'user') throw new HttpError(404, 'not found');
  const o = await withClient(c);
  if (!o) throw new HttpError(404, 'not found');
  if (!action.startsWith('manage_') && (await kanakkuGate(o))) throw new HttpError(403, 'Connect Kanakku first');
  return o;
}

export const MAX_FILES = 30;
export const MAX_IMAGE = 10 * 1024 * 1024;
export const MAX_FILE = 20 * 1024 * 1024;
export const MAX_CAPTION = 1000;
export const MAX_MESSAGE = 2000;

export type UploadItem = { file: File; caption: string; mime: string; isImage: boolean };

const extMime: Record<string, string> = {
  pdf: 'application/pdf',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  zip: 'application/zip',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
};

/** The file's type: what the browser said, else from its name. */
export function fileMime(f: { type: string; name: string }): string {
  if (f.type === 'image/jpg') return 'image/jpeg';
  if (f.type) return f.type;
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  return extMime[ext] ?? 'application/octet-stream';
}

/**
 * Checks an owner upload: every file has its own caption (same order), nothing empty, within the size limits.
 * Throws HttpError(400) for the whole request when a caption is missing: nothing is uploaded without one.
 */
export function prepareUploads(files: File[], captions: string[]): UploadItem[] {
  if (!files.length) throw new HttpError(400, 'Choose at least one file');
  if (files.length > MAX_FILES) throw new HttpError(400, `Up to ${MAX_FILES} files at a time`);
  if (captions.length !== files.length) throw new HttpError(400, 'Write a caption for every file');
  return files.map((file, i) => {
    const caption = captions[i]!.trim();
    if (!caption) throw new HttpError(400, `Write a caption for ${file.name}`, { index: i });
    if (caption.length > MAX_CAPTION) throw new HttpError(400, `The caption for ${file.name} is too long`, { index: i });
    const mime = fileMime(file);
    const isImage = mime.startsWith('image/') && documentClass(mime, file.name) === 'image';
    const max = isImage ? MAX_IMAGE : MAX_FILE;
    if (file.size > max) throw new HttpError(400, `${file.name} is larger than ${max / 1048576} MB`, { index: i });
    if (!file.size) throw new HttpError(400, `${file.name} is empty`, { index: i });
    return { file, caption, mime, isImage };
  });
}

const senderName = (o: OwnerContext) => `${o.user.name || 'Owner'} (sent in the app)`;

/** Each file becomes a capture of the business with its caption, read exactly like a WhatsApp attachment. */
export async function ownerUpload(o: OwnerContext, items: UploadItem[]): Promise<string[]> {
  const ids: string[] = [];
  const now = new Date();
  for (const it of items) {
    const id = randomUUID();
    const ext = (it.file.name.split('.').pop() ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || (it.isImage ? 'jpg' : 'bin');
    const key = keys.original(o.firmId, o.clientId, now, id, ext).replace(/\.orig\./, '.upload.');
    await putObject(key, Buffer.from(await it.file.arrayBuffer()), it.mime);
    const said = statedPasswords(it.caption);
    await o.db(async (tx) => {
      await tx.insert(captures).values({
        id,
        firmId: o.firmId,
        clientId: o.clientId,
        clientGroupId: null,
        waMessageId: `UPLOAD-${id}`,
        senderName: senderName(o),
        messageTs: now,
        caption: said.masked,
        kind: it.isImage ? 'image' : 'document',
        documentName: it.isImage ? null : it.file.name,
        documentMime: it.isImage ? null : it.mime,
        mime: it.mime,
        bytes: it.file.size,
        rawMessage: { upload: { key, mime: it.mime, name: it.file.name, by: o.user.id } },
        status: 'received',
      });
      for (const p of said.passwords) await rememberFilePassword(tx, o.clientId, p);
      await audit(tx, { firmId: o.firmId, actorUserId: o.user.id, action: 'capture.upload', entity: 'capture', entityId: id, meta: { clientId: o.clientId, name: it.file.name, bytes: it.file.size, mime: it.mime, owner: true } });
    });
    if (said.passwords.length) await retryLockedFiles(o.firmId, o.clientId);
    await enqueue('ingest-media', { firmId: o.firmId, captureId: id }, { jobId: `ingest-${id}`, ...RETRY });
    ids.push(id);
  }
  return ids;
}

/** A typed message ("paid Ravi 5000 cash for rent") is read like a WhatsApp text. */
export async function ownerMessage(o: OwnerContext, text: string): Promise<string> {
  const body = text.trim();
  if (!body) throw new HttpError(400, 'Type a message');
  if (body.length > MAX_MESSAGE) throw new HttpError(400, 'The message is too long');
  const id = randomUUID();
  const said = statedPasswords(body);
  await o.db(async (tx) => {
    await tx.insert(captures).values({
      id,
      firmId: o.firmId,
      clientId: o.clientId,
      clientGroupId: null,
      waMessageId: `MSG-${id}`,
      senderName: senderName(o),
      messageTs: new Date(),
      kind: 'text',
      textBody: said.masked,
      rawMessage: maskRawMessage({ typed: { by: o.user.id } }),
      status: 'queued',
    });
    for (const p of said.passwords) await rememberFilePassword(tx, o.clientId, p);
    await audit(tx, { firmId: o.firmId, actorUserId: o.user.id, action: 'capture.message', entity: 'capture', entityId: id, meta: { clientId: o.clientId, owner: true } });
  });
  if (said.passwords.length) await retryLockedFiles(o.firmId, o.clientId);
  await enqueue('parse-text', { firmId: o.firmId, captureId: id }, { jobId: `text-${id}`, attempts: 3 });
  return id;
}

const STATUS_WORDS: Record<string, string> = {
  received: 'Waiting',
  queued: 'Waiting',
  processing: 'Reading',
  awaiting_key: 'Waiting',
  extracted: 'Done',
  not_payment: 'Saved',
  failed: 'Could not read',
  not_entry: 'No money in it',
  statement: 'Bank statement',
};

/** How a file kept in Documents went: "Saved" is said only when it was really worked, never while it waits or could not be told. */
function fileStatus(d: { status: string; reason: string | null; result: DocumentResult | null; fresh: boolean; name: string }): { status: string; failed: boolean; note: string | null } {
  if (d.status === 'uploaded' || d.status === 'reading') return { status: 'Reading', failed: false, note: null };
  if (d.status === 'needs_check') {
    const sheet = /\.(xlsx|xls|csv)$/i.test(d.name);
    return { status: 'Not entered', failed: true, note: sheet ? 'We could not tell what this list is. Delete it and send it again with the caption Sales or Purchase' : 'We could not tell what this file is. Delete it and send it again with a caption saying what it is' };
  }
  if (d.status === 'cant_read') return { status: 'Could not read', failed: true, note: d.reason };
  // Sorted a moment ago: its entries are still being made. (A paper only kept for reference never gets a result.)
  if (d.status === 'sorted' && !d.result && d.fresh) return { status: 'Reading', failed: false, note: null };
  const left = sheetsNotRead(d.result?.note).lines, made = d.result?.entries ?? 0;
  if (!made && (d.result?.held || /not read|could not be read|columns were not found/i.test(d.result?.note ?? ''))) {
    return { status: 'Not entered', failed: true, note: /API key|AI key/i.test(d.result?.note ?? '') ? 'This file needs the AI reader, which is not switched on. Type what happened as a message instead' : d.result?.note ?? null };
  }
  const note = [made ? `${made} ${made === 1 ? 'entry' : 'entries'} made` : '', ...left].filter(Boolean).join(' · ') || null;
  return { status: made ? 'Done' : 'Saved', failed: false, note };
}

/** What the owner sent, newest first, with a plain status: the latest 20, or everything with `limit` null. */
export async function recentSends(o: OwnerContext, limit: number | null = 20) {
  const rows = await o.db((tx) => {
    const all = tx
      .select({ id: captures.id, at: captures.messageTs, kind: captures.kind, caption: captures.caption, text: captures.textBody, name: captures.documentName, status: captures.status, error: captures.error, gone: captures.imageDeletedAt, stored: sql<boolean>`coalesce(${captures.imageKey}, ${captures.originalKey}) is not null`,
        doc: sql<{ status: string; reason: string | null; result: DocumentResult | null; fresh: boolean; statement: string | null } | null>`(select jsonb_build_object('fresh', d.updated_at > now() - interval '3 minutes', 'status', d.status, 'reason', d.reason, 'result', d.result, 'statement', d.statement_id) from client_documents d where d.capture_id = "captures"."id" order by d.created_at limit 1)`,
        statementId: sql<string | null>`(select s.id from bank_statements s where s.capture_id = ${captures.id} limit 1)`, documentId: sql<string | null>`(select d.id from client_documents d where d.capture_id = ${captures.id} limit 1)` })
      .from(captures)
      .where(and(eq(captures.firmId, o.firmId), eq(captures.clientId, o.clientId)))
      .orderBy(desc(captures.messageTs));
    return limit === null ? all : all.limit(limit);
  });
  return rows.map((r) => {
   const file = r.status === 'not_payment' && r.doc && !r.doc.statement ? fileStatus({ ...r.doc, name: r.name ?? '' }) : null;
   return {
    id: r.id,
    at: r.at.toISOString(),
    what: r.kind === 'text' ? (r.text ?? '') : `${r.name ?? (r.kind === 'image' ? 'Photo' : 'File')}${r.caption ? ` — ${r.caption}` : ''}`,
    status: file ? file.status : r.status === 'not_entry' && / opening -?₹[\d,.]+ on /.test(r.error ?? '') ? 'Opening balance saved' : (STATUS_WORDS[r.status] ?? r.status),
    failed: file ? file.failed : r.status === 'failed',
    error: file ? file.note : r.error,
    /** where the photo or file itself opens; null for a message, or a file no longer kept */
    file: r.kind === 'text' || r.gone ? null : r.statementId ? `/api/statements/${r.statementId}/file` : r.documentId ? `/api/documents/${r.documentId}/file` : r.stored ? `/api/captures/${r.id}/image` : null,
    isPhoto: r.kind === 'image',
    /** a line worth showing though nothing failed: entries made, sheets left out */
    note: file && !file.failed ? file.note : null,
   };
  });
}
export type RecentSend = Awaited<ReturnType<typeof recentSends>>[number];

/** The business details shown in the user's Settings. */
export async function ownerBusiness(o: OwnerContext) {
  const [cl] = await o.db((tx) =>
    tx.select({ name: clients.name, gstin: clients.gstin, contactName: clients.contactName, phone: clients.phone, email: clients.email }).from(clients).where(and(eq(clients.firmId, o.firmId), eq(clients.id, o.clientId))),
  );
  return { name: cl?.name ?? o.clientName, gstin: cl?.gstin ?? '', contactName: cl?.contactName ?? '', phone: cl?.phone ?? '', email: cl?.email ?? '', loginEmail: o.user.email };
}

/**
 * Clear all: a fresh start in one step, all of it or none. Every photo, file and message, every entry and question, the
 * whole Books (vouchers, orders, accounts, reports), bank accounts with their openings, and what was remembered from
 * reading the files. The login, the business's Settings and its WhatsApp link stay.
 */
export async function clearOwner(o: OwnerContext): Promise<void> {
  const { fileKeys } = await o.db(async (tx) => {
    const r = await clearClientData(tx, o.firmId, o.clientId, o.user.id);
    await tx.delete(documentReads).where(and(eq(documentReads.firmId, o.firmId), eq(documentReads.clientId, o.clientId)));
    return r;
  });
  await removeClearedFiles(o.clientId, fileKeys);
  await publish(o.firmId, { type: 'books', clientId: o.clientId, posted: 0, cancelled: 0, failed: 0 });
}
