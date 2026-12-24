/**
 * Typed client + webhook parsers for Evolution API v2.3.7 (Baileys 7.0.0-rc.9).
 * Endpoint/payload shapes are verified in backend/docs/adr/0002-evolution-api.md — keep both in sync when the
 * pinned image tag changes.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class EvolutionError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly path: string,
  ) {
    super(`Evolution ${path} failed with ${status}: ${summarize(body)}`);
    this.name = 'EvolutionError';
  }
}

function summarize(body: unknown): string {
  if (typeof body === 'string') return body.slice(0, 300);
  try {
    return JSON.stringify(body).slice(0, 300);
  } catch {
    return String(body);
  }
}

/** Events we subscribe to. `POST /webhook/set` takes these uppercase names. */
export const WEBHOOK_EVENTS = ['QRCODE_UPDATED', 'CONNECTION_UPDATE', 'MESSAGES_UPSERT', 'MESSAGES_EDITED', 'GROUPS_UPSERT'] as const;
export type WebhookEventName = (typeof WEBHOOK_EVENTS)[number];

export interface MessageKey {
  id: string;
  remoteJid: string;
  fromMe: boolean;
  participant?: string | null;
  /** Baileys 7: phone-number JID when `participant` is a privacy id (@lid). */
  participantAlt?: string | null;
  remoteJidAlt?: string | null;
  addressingMode?: string | null;
}

/** The WhatsApp message as Evolution forwards it (`data` of messages.upsert). Kept loose on purpose. */
export interface WaMessage {
  key: MessageKey;
  message?: Record<string, unknown> | null;
}

export interface CreateInstanceResult {
  instance: { instanceName: string; instanceId: string; integration: string; status: string };
  /** Per-instance API token. */
  hash: string;
  qrcode?: QrCode;
}

export interface QrCode {
  pairingCode?: string | null;
  /** Raw QR payload ("2@..."). */
  code?: string;
  /** data:image/png;base64,... */
  base64?: string;
  count?: number;
}

export type ConnectionStateValue = 'open' | 'connecting' | 'close' | 'refused';

export interface EvolutionGroup {
  id: string;
  subject: string;
  size?: number;
  owner?: string | null;
  creation?: number;
  desc?: string | null;
  announce?: boolean;
  restrict?: boolean;
  isCommunity?: boolean;
  isCommunityAnnounce?: boolean;
  pictureUrl?: string | null;
}

export interface GroupParticipant {
  id: string;
  lid?: string;
  phoneNumber?: string;
  admin?: 'admin' | 'superadmin' | null;
  name?: string;
}

export interface SendTextInput {
  /** Group JID (…@g.us) or phone number. */
  number: string;
  text: string;
  /**
   * Message to reply to. Pass the original `message` too: with DATABASE_SAVE_DATA_NEW_MESSAGE=false,
   * Evolution cannot look the message up by id and silently drops the quote.
   */
  quoted?: WaMessage;
}

export interface SendMediaInput {
  number: string;
  mediatype: 'document' | 'image';
  mimetype: string;
  base64: string;
  fileName: string;
  caption?: string;
}

export interface SentMessage {
  key: MessageKey;
  messageTimestamp?: number;
  status?: string;
  [k: string]: unknown;
}

export class EvolutionClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(opts: { baseUrl: string; apiKey: string; fetch?: FetchLike; timeoutMs?: number }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.fetchImpl = opts.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  private async request<T>(method: string, path: string, body?: unknown, timeoutMs = this.timeoutMs): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: { apikey: this.apiKey, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let parsed: unknown = text;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        /* non-JSON body: keep as text */
      }
    }
    if (!res.ok) throw new EvolutionError(res.status, parsed, path);
    return parsed as T;
  }

  private static seg(name: string) {
    return encodeURIComponent(name);
  }

  createInstance(name: string): Promise<CreateInstanceResult> {
    return this.request('POST', '/instance/create', {
      instanceName: name,
      qrcode: true,
      integration: 'WHATSAPP-BAILEYS',
    });
  }

  /** Starts/continues the session and returns the current QR. Once connected, returns only `instance`. */
  async connect(name: string): Promise<QrCode> {
    const r = await this.request<QrCode & { instance?: unknown }>(
      'GET',
      `/instance/connect/${EvolutionClient.seg(name)}`,
    );
    return { base64: r.base64, code: r.code, pairingCode: r.pairingCode ?? null, count: r.count };
  }

  async connectionState(name: string): Promise<ConnectionStateValue | 'unknown'> {
    const r = await this.request<{ instance?: { state?: string } }>(
      'GET',
      `/instance/connectionState/${EvolutionClient.seg(name)}`,
    );
    const s = r.instance?.state;
    return s === 'open' || s === 'connecting' || s === 'close' || s === 'refused' ? s : 'unknown';
  }

  async logout(name: string): Promise<void> {
    await this.request('DELETE', `/instance/logout/${EvolutionClient.seg(name)}`);
  }

  async deleteInstance(name: string): Promise<void> {
    await this.request('DELETE', `/instance/delete/${EvolutionClient.seg(name)}`);
  }

  /** Body must be nested under `webhook` in v2.3.7 (a flat body is rejected with 400). */
  async setWebhook(
    name: string,
    opts: { url: string; secret: string; events?: readonly WebhookEventName[] },
  ): Promise<void> {
    await this.request('POST', `/webhook/set/${EvolutionClient.seg(name)}`, {
      webhook: {
        enabled: true,
        url: opts.url,
        headers: { 'x-ll-secret': opts.secret },
        byEvents: false,
        base64: false,
        events: [...(opts.events ?? WEBHOOK_EVENTS)],
      },
    });
  }

  /** Slow on a number in many groups (187 groups took 70 s), so it gets five minutes. */
  fetchAllGroups(name: string): Promise<EvolutionGroup[]> {
    return this.request('GET', `/group/fetchAllGroups/${EvolutionClient.seg(name)}?getParticipants=false`, undefined, 300_000);
  }

  /** One group the number is in; quick however many groups there are. */
  groupInfo(name: string, groupJid: string): Promise<EvolutionGroup> {
    return this.request('GET', `/group/findGroupInfos/${EvolutionClient.seg(name)}?groupJid=${encodeURIComponent(groupJid)}`);
  }

  async participants(name: string, groupJid: string): Promise<GroupParticipant[]> {
    const r = await this.request<{ participants?: GroupParticipant[] }>(
      'GET',
      `/group/participants/${EvolutionClient.seg(name)}?groupJid=${encodeURIComponent(groupJid)}`,
    );
    return r.participants ?? [];
  }

  /**
   * Is the linked number an admin of this group? `ownJid` is the connection's wuid
   * (e.g. 919876543210@s.whatsapp.net); participants may be listed by @lid, so compare against
   * id, phoneNumber and lid by their digits.
   */
  async isAdmin(name: string, groupJid: string, ownJid: string, ownLid?: string | null): Promise<boolean> {
    const own = new Set([jidUser(ownJid), ownLid ? jidUser(ownLid) : null].filter(Boolean));
    const list = await this.participants(name, groupJid);
    return list.some(
      (p) =>
        (p.admin === 'admin' || p.admin === 'superadmin') &&
        [p.id, p.phoneNumber, p.lid].some((j) => j && own.has(jidUser(j))),
    );
  }

  /** Requires the linked number to be a group admin; Evolution returns 404 otherwise. */
  async inviteCode(name: string, groupJid: string): Promise<string> {
    const r = await this.request<{ inviteCode: string; inviteUrl: string }>(
      'GET',
      `/group/inviteCode/${EvolutionClient.seg(name)}?groupJid=${encodeURIComponent(groupJid)}`,
    );
    return r.inviteCode;
  }

  /**
   * Download media. Pass the full `{ key, message }` from the webhook: with message persistence off,
   * a key-only lookup fails with 400 "Message not found".
   */
  async getBase64FromMediaMessage(name: string, msg: WaMessage): Promise<{ base64: string; mimetype: string }> {
    const r = await this.request<{ base64?: string; mimetype?: string }>(
      'POST',
      `/chat/getBase64FromMediaMessage/${EvolutionClient.seg(name)}`,
      { message: msg.message ? { key: msg.key, message: msg.message } : { key: msg.key }, convertToMp4: false },
    );
    if (!r?.base64) throw new EvolutionError(502, r, 'getBase64FromMediaMessage: empty media');
    return { base64: r.base64, mimetype: r.mimetype ?? 'application/octet-stream' };
  }

  sendText(name: string, input: SendTextInput): Promise<SentMessage> {
    return this.request('POST', `/message/sendText/${EvolutionClient.seg(name)}`, {
      number: input.number,
      text: input.text,
      ...(input.quoted
        ? { quoted: { key: input.quoted.key, ...(input.quoted.message ? { message: input.quoted.message } : {}) } }
        : {}),
    });
  }

  /**
   * Sends a file (e.g. the report PDF) to a chat. Evolution v2 `POST /message/sendMedia/{instance}` with
   * `{ number, mediatype, mimetype, caption, media (base64, no data: prefix), fileName }` — checked against the
   * pinned v2.3.x API (ADR 0002). Always a human click; never automatic.
   */
  sendMedia(name: string, input: SendMediaInput): Promise<SentMessage> {
    return this.request('POST', `/message/sendMedia/${EvolutionClient.seg(name)}`, {
      number: input.number,
      mediatype: input.mediatype,
      mimetype: input.mimetype,
      caption: input.caption ?? '',
      media: input.base64,
      fileName: input.fileName,
    });
  }

  /** `reaction` is an emoji; empty string removes a reaction. */
  sendReaction(name: string, key: MessageKey, reaction: string): Promise<SentMessage> {
    return this.request('POST', `/message/sendReaction/${EvolutionClient.seg(name)}`, {
      key: { id: key.id, remoteJid: key.remoteJid, fromMe: key.fromMe, participant: key.participant ?? undefined },
      reaction,
    });
  }
}

// ------------------------------------------------------------------------------------------- webhooks

export type NormalizedEventName = WebhookEventName | 'other';

export interface EvolutionEvent {
  event: NormalizedEventName;
  /** As received, e.g. "messages.upsert". */
  rawEvent: string;
  instance: string;
  data: unknown;
  /** Linked number's JID (absent before the first connection). */
  sender: string | null;
  dateTime: string | null;
}

/** "messages.upsert" | "MESSAGES_UPSERT" | "messages-upsert" → "MESSAGES_UPSERT". */
export function normalizeEventName(raw: string): NormalizedEventName {
  const n = raw.replace(/[.-]/g, '_').toUpperCase();
  return (WEBHOOK_EVENTS as readonly string[]).includes(n) ? (n as WebhookEventName) : 'other';
}

export function parseWebhook(body: unknown): EvolutionEvent | null {
  if (!isObj(body) || typeof body.event !== 'string') return null;
  return {
    event: normalizeEventName(body.event),
    rawEvent: body.event,
    instance: typeof body.instance === 'string' ? body.instance : '',
    data: body.data,
    sender: typeof body.sender === 'string' ? body.sender : null,
    dateTime: typeof body.date_time === 'string' ? body.date_time : null,
  };
}

export interface ImageMessageInfo {
  messageId: string;
  groupJid: string;
  /** As sent: a phone JID (…@s.whatsapp.net) or a privacy id (…@lid). */
  participantJid: string | null;
  /** Phone JID when known (participant itself, or participantAlt for @lid). Never guessed. */
  participantPhoneJid: string | null;
  pushName: string | null;
  caption: string | null;
  mimetype: string | null;
  fileLength: number | null;
  timestamp: Date;
  /** Sent from the firm's own connected number. */
  fromMe: boolean;
  /** Id of the message this one replies to, if any. */
  quotedStanzaId: string | null;
  /** The `{ key, message }` needed later for media download and quoted replies. */
  raw: WaMessage;
}

/**
 * Returns the image message from a messages.upsert `data`, or null for anything we ignore:
 * fromMe, non-group chats, non-image messages.
 */
export function extractImageMessage(data: unknown, opts: { fromMe?: boolean } = {}): ImageMessageInfo | null {
  if (!isObj(data) || !isObj(data.key) || !isObj(data.message)) return null;
  const key = data.key as unknown as MessageKey;
  if (key.fromMe && !opts.fromMe) return null;
  if (typeof key.id !== 'string' || typeof key.remoteJid !== 'string') return null;
  if (!key.remoteJid.endsWith('@g.us')) return null;
  const img = data.message.imageMessage;
  if (!isObj(img)) return null;

  const contextInfo = (isObj(img.contextInfo) ? img.contextInfo : isObj(data.contextInfo) ? data.contextInfo : null) as
    | Record<string, unknown>
    | null;
  const participant = str(key.participant);

  return {
    messageId: key.id,
    groupJid: key.remoteJid,
    participantJid: participant,
    participantPhoneJid: phoneJidOf(participant, str(key.participantAlt)),
    pushName: str(data.pushName),
    caption: str(img.caption),
    mimetype: str(img.mimetype),
    fileLength: num(img.fileLength),
    timestamp: toDate(data.messageTimestamp),
    fromMe: !!key.fromMe,
    quotedStanzaId: contextInfo ? str(contextInfo.stanzaId) : null,
    raw: { key, message: data.message },
  };
}

export type GroupMessage =
  | ({ kind: 'image' } & ImageMessageInfo)
  | ({ kind: 'text'; text: string } & Omit<ImageMessageInfo, 'caption' | 'mimetype' | 'fileLength'> & { caption: null; mimetype: null; fileLength: null })
  | ({ kind: 'document'; fileName: string | null; unsupported?: string } & ImageMessageInfo);

/** Mime types accepted as WhatsApp documents (§5.1). Anything else is ignored. */
export const DOCUMENT_MIMES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'application/csv',
  'text/comma-separated-values',
  'application/vnd.ms-excel',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/zip',
  'application/x-zip-compressed',
  'application/xml',
  'text/xml',
  'application/json',
] as const;

export function documentClass(mime: string | null, fileName: string | null): 'pdf' | 'xlsx' | 'csv' | 'image' | 'zip' | 'file' | null {
  const m = (mime ?? '').toLowerCase();
  const f = (fileName ?? '').toLowerCase();
  // A ZIP is opened by ingest-media: each PDF / Excel / CSV / image inside becomes its own capture.
  if (m === 'application/zip' || m === 'application/x-zip-compressed' || f.endsWith('.zip')) return 'zip';
  if (m === 'application/pdf' || f.endsWith('.pdf')) return 'pdf';
  if (m.includes('spreadsheetml') || f.endsWith('.xlsx')) return 'xlsx';
  if (m.includes('csv') || f.endsWith('.csv') || (m === 'application/vnd.ms-excel' && f.endsWith('.csv'))) return 'csv';
  if (m.startsWith('image/') || /\.(jpe?g|png|webp)$/.test(f)) return 'image';
  // Old Excel (.xls), XML (Tally exports) and JSON: filed in the client's Documents, which sorts them like an upload.
  if (m === 'application/vnd.ms-excel' || f.endsWith('.xls')) return 'file';
  if (m.endsWith('/xml') || f.endsWith('.xml') || m === 'application/json' || f.endsWith('.json')) return 'file';
  return null;
}

/**
 * A WhatsApp PDF goes to the statements inbox only when its file name says so: "statement" / "stmt" / "passbook",
 * the word "bank", or a bank's name or short code (SBI, HDFC, CUB…). Every other PDF is filed in the client's
 * Documents, which sorts it (bills, invoices, and statements that were not named as such).
 */
export function isStatementFileName(fileName: string | null | undefined): boolean {
  if (!fileName) return false;
  const n = ` ${fileName.toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/[^a-z0-9]+/g, ' ')} `;
  if (/\b(e ?statement|statement|stmt|passbook|bank)\b/.test(n)) return true;
  return / (sbi|hdfc|icici|axis|kotak|canara|iob|cub|kvb|tmb|pnb|bob|boi|idbi|idfc|indusind|federal|equitas|yes ?bank|union bank|indian bank|city union|karur vysya|tamilnad mercantile|south indian|bank of baroda|bank of india|state bank|au bank) /.test(n);
}

/** §5.1 fast path: a caption that says it is a statement routes straight to the statements inbox (no AI). */
export const isStatementCaption = (caption: string | null | undefined) => !!caption && /\b(statement|stmt|passbook|bank\s*stmt)\b/i.test(caption);

/**
 * Image, text or document message from a group, or null for anything ignored (fromMe, non-group, stickers, audio,
 * reactions, unsupported documents). `extractImageMessage` stays for existing callers.
 */
export function extractGroupMessage(data: unknown, opts: { fromMe?: boolean } = {}): GroupMessage | null {
  const img = extractImageMessage(data, opts);
  if (img) return { kind: 'image', ...img };
  if (!isObj(data) || !isObj(data.key) || !isObj(data.message)) return null;
  const key = data.key as unknown as MessageKey;
  if (key.fromMe && !opts.fromMe) return null;
  if (typeof key.id !== 'string' || typeof key.remoteJid !== 'string' || !key.remoteJid.endsWith('@g.us')) return null;
  const msg = data.message as Record<string, unknown>;
  const participant = str(key.participant);
  const base = {
    messageId: key.id,
    groupJid: key.remoteJid,
    participantJid: participant,
    participantPhoneJid: phoneJidOf(participant, str(key.participantAlt)),
    pushName: str(data.pushName),
    timestamp: toDate(data.messageTimestamp),
    fromMe: !!key.fromMe,
    raw: { key, message: data.message } as WaMessage,
  };
  const ctxOf = (o: Record<string, unknown> | null) =>
    (o && isObj(o.contextInfo) ? o.contextInfo : isObj(data.contextInfo) ? data.contextInfo : null) as Record<string, unknown> | null;

  const wrapped = isObj(msg.documentWithCaptionMessage) && isObj(msg.documentWithCaptionMessage.message) ? (msg.documentWithCaptionMessage.message as Record<string, unknown>) : null;
  const doc = isObj(msg.documentMessage) ? msg.documentMessage : wrapped && isObj(wrapped.documentMessage) ? wrapped.documentMessage : null;
  if (doc) {
    const mimetype = str(doc.mimetype);
    const fileName = str(doc.fileName) ?? str(doc.title);
    const ctx = ctxOf(doc);
    // A file of a kind that cannot be read (Word, audio, …) is still kept, with the reason, never dropped unseen.
    const ext = (fileName?.match(/\.([a-z0-9]{1,8})$/i)?.[1] ?? mimetype ?? 'unknown').toLowerCase();
    const unsupported = documentClass(mimetype, fileName) ? undefined : `This file type (.${ext}) cannot be read — send it as PDF, Excel, CSV or a photo`;
    return { kind: 'document', ...base, caption: str(doc.caption), mimetype, fileLength: num(doc.fileLength), fileName, quotedStanzaId: ctx ? str(ctx.stanzaId) : null, ...(unsupported ? { unsupported } : {}) };
  }

  const ext = isObj(msg.extendedTextMessage) ? msg.extendedTextMessage : null;
  const text = str(msg.conversation) ?? (ext ? str(ext.text) : null);
  if (text && text.trim()) {
    const ctx = ctxOf(ext);
    return { kind: 'text', ...base, text: text.trim().slice(0, 4000), caption: null, mimetype: null, fileLength: null, quotedStanzaId: ctx ? str(ctx.stanzaId) : null };
  }
  return null;
}

/**
 * A text message the sender edited (messages.edited: WhatsApp's protocol message), or null for anything else (a
 * delete, an edited photo caption, a direct chat). `fromMe` in it is the sender's own view, so it means nothing here.
 */
export function extractTextEdit(data: unknown): { messageId: string; groupJid: string; text: string; version: string } | null {
  if (!isObj(data) || !isObj(data.key) || !isObj(data.editedMessage)) return null;
  if (data.type !== undefined && data.type !== 'MESSAGE_EDIT' && data.type !== 14) return null;
  const id = str(data.key.id);
  const groupJid = str(data.key.remoteJid);
  if (!id || !groupJid?.endsWith('@g.us')) return null;
  const msg = data.editedMessage;
  const text = (str(msg.conversation) ?? (isObj(msg.extendedTextMessage) ? str(msg.extendedTextMessage.text) : null))?.trim();
  if (!text) return null;
  const at = data.timestampMs;
  return { messageId: id, groupJid, text: text.slice(0, 4000), version: typeof at === 'string' || typeof at === 'number' ? String(at).replace(/\D/g, '') : String(Date.now()) };
}

/** E.164 ("+919876543210") from a phone JID; null for @lid or anything else. */
export function phoneFromJid(jid: string | null | undefined): string | null {
  if (!jid || !jid.endsWith('@s.whatsapp.net')) return null;
  const digits = jidUser(jid);
  return /^\d{8,15}$/.test(digits) ? `+${digits}` : null;
}

export interface ConnectionUpdate {
  state: ConnectionStateValue | 'unknown';
  /** Linked phone JID, present on state=open. */
  wuid: string | null;
  profileName: string | null;
  statusReason: number | null;
}

export function parseConnectionUpdate(data: unknown): ConnectionUpdate {
  const d = isObj(data) ? data : {};
  const s = d.state;
  return {
    state: s === 'open' || s === 'connecting' || s === 'close' || s === 'refused' ? s : 'unknown',
    wuid: str(d.wuid),
    profileName: str(d.profileName),
    statusReason: num(d.statusReason),
  };
}

/** Phone (E.164) of the linked number from a connection.update `data` (or the envelope `sender`). */
export function ownPhoneFromConnection(data: unknown, sender?: string | null): string | null {
  return phoneFromJid(parseConnectionUpdate(data).wuid ?? sender ?? null);
}

/** qrcode.updated `data` → data-URL PNG, or null (e.g. the "QR code limit reached" variant). */
export function qrFromUpdate(data: unknown): string | null {
  if (!isObj(data) || !isObj(data.qrcode)) return null;
  return str(data.qrcode.base64);
}

/** groups.upsert `data` (array of group metadata) → id/subject pairs. */
export function groupsFromUpsert(data: unknown): { id: string; subject: string }[] {
  const arr = Array.isArray(data) ? data : isObj(data) ? [data] : [];
  return arr
    .filter(isObj)
    .filter((g) => typeof g.id === 'string' && g.id.endsWith('@g.us'))
    .map((g) => ({ id: g.id as string, subject: typeof g.subject === 'string' ? g.subject : '' }));
}

// ------------------------------------------------------------------------------------------- helpers

function phoneJidOf(participant: string | null, alt: string | null): string | null {
  if (participant?.endsWith('@s.whatsapp.net')) return participant;
  if (alt?.endsWith('@s.whatsapp.net')) return alt;
  return null;
}

/** "919876543210:12@s.whatsapp.net" → "919876543210". */
export function jidUser(jid: string): string {
  return jid.split('@')[0]!.split(':')[0]!;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}
function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  // protobuf Long serialized as { low, high, unsigned }
  if (isObj(v) && typeof v.low === 'number' && typeof v.high === 'number') return v.high * 2 ** 32 + (v.low >>> 0);
  return null;
}
function toDate(v: unknown): Date {
  const n = num(v);
  return n === null ? new Date() : new Date(n < 1e12 ? n * 1000 : n);
}
