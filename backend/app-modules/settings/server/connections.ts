import 'server-only';
import { decryptSecret, encryptSecret } from '@ledgerlens/core';
import { and, asc, clientDocuments, clients, eq, inArray, isNull, lt, mcpConnections, mcpItems, sql, type McpTool } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { MAX_DOCUMENT_BYTES, storeDocument } from '../../clients/server/documents';
import { HttpError, type FirmContext } from '../../shared/server/context';
import { hint } from './api-keys';
import { McpError, pull, readOffer } from './mcp/client';
import { fileHash, rowHash, rowsToExcel, type PulledFile, type Row } from './mcp/items';
import { checkAddress } from './mcp/net';

/** Connections belong to a Company login only: for a User login they do not exist. */
export function companyOnly(c: Pick<FirmContext, 'firm'>) {
  if (c.firm.kind === 'user') throw new HttpError(404, 'not found');
}

const asHttp = (e: unknown): never => {
  if (e instanceof McpError) throw new HttpError(400, e.message);
  throw e;
};

export interface ConnectionView { id: string; name: string; url: string; keyHint: string | null; tools: McpTool[]; hiddenTools: number; hasFiles: boolean; lastFetchedAt: string | null }

/** The company's connections (never the key itself) and the clients data can be taken for. */
export async function loadConnections(c: FirmContext): Promise<{ connections: ConnectionView[]; clients: { id: string; name: string }[] }> {
  companyOnly(c);
  return c.db(async (tx) => ({
    connections: (
      await tx
        .select({ id: mcpConnections.id, name: mcpConnections.name, url: mcpConnections.url, keyHint: mcpConnections.keyHint, tools: mcpConnections.tools, hiddenTools: mcpConnections.hiddenTools, hasFiles: mcpConnections.hasFiles, lastFetchedAt: mcpConnections.lastFetchedAt })
        .from(mcpConnections)
        .where(eq(mcpConnections.firmId, c.firmId))
        .orderBy(asc(mcpConnections.createdAt))
    ).map((r) => ({ ...r, lastFetchedAt: r.lastFetchedAt?.toISOString() ?? null })),
    clients: await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, c.firmId), isNull(clients.archivedAt))).orderBy(sql`lower(${clients.name})`),
  }));
}

async function load(c: FirmContext, id: string) {
  companyOnly(c);
  const [r] = await c.db((tx) => tx.select().from(mcpConnections).where(and(eq(mcpConnections.firmId, c.firmId), eq(mcpConnections.id, id))));
  if (!r) throw new HttpError(404, 'This connection was removed');
  return { ...r, key: r.keyEnc ? decryptSecret(r.keyEnc, process.env.ENCRYPTION_KEY!) : null };
}

const nothing = 'Connected, but this project offers no data to read.';

export async function connectProject(c: FirmContext, b: { name: string; url: string; key?: string }): Promise<string> {
  companyOnly(c);
  const a = checkAddress(b.url);
  if (!a.ok) throw new HttpError(400, a.error);
  const [same] = await c.db((tx) => tx.select({ name: mcpConnections.name }).from(mcpConnections).where(and(eq(mcpConnections.firmId, c.firmId), eq(mcpConnections.url, a.url))));
  if (same) throw new HttpError(409, `This address is already connected as “${same.name}”`);
  const offer = await readOffer(a.url, b.key || null).catch(asHttp);
  if (!offer.tools.length && !offer.hasFiles) throw new HttpError(400, nothing);
  return c.db(async (tx) => {
    const [r] = await tx
      .insert(mcpConnections)
      .values({ firmId: c.firmId, name: b.name, url: a.url, ...(b.key ? { keyEnc: encryptSecret(b.key, process.env.ENCRYPTION_KEY!), keyHint: hint(b.key) } : {}), ...offer })
      .returning({ id: mcpConnections.id });
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'connection.add', entity: 'mcp_connection', entityId: r!.id, meta: { name: b.name, host: new URL(a.url).host } });
    return r!.id;
  });
}

/** Asks the project again what it offers; with a key, replaces the saved key once the project accepts it. */
export async function refreshProject(c: FirmContext, id: string, key?: string) {
  const r = await load(c, id);
  const offer = await readOffer(r.url, key || r.key).catch(asHttp);
  if (!offer.tools.length && !offer.hasFiles) throw new HttpError(400, nothing);
  await c.db(async (tx) => {
    await tx.update(mcpConnections).set({ ...offer, ...(key ? { keyEnc: encryptSecret(key, process.env.ENCRYPTION_KEY!), keyHint: hint(key) } : {}) }).where(eq(mcpConnections.id, id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: key ? 'connection.key_update' : 'connection.refresh', entity: 'mcp_connection', entityId: id, meta: { name: r.name } });
  });
}

/** Disconnects and deletes the key. Documents already taken stay with the client. */
export async function disconnectProject(c: FirmContext, id: string) {
  const r = await load(c, id);
  await c.db(async (tx) => {
    await tx.delete(mcpConnections).where(and(eq(mcpConnections.firmId, c.firmId), eq(mcpConnections.id, id)));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'connection.remove', entity: 'mcp_connection', entityId: id, meta: { name: r.name } });
  });
}

type Prop = { type?: string | string[]; enum?: unknown[] };
/** What a person filled in, in the kinds the tool asks for; empty boxes are left out. */
export function toolArgs(schema: Record<string, unknown>, given: Record<string, string>): Record<string, unknown> {
  const props = (schema.properties ?? {}) as Record<string, Prop>;
  const out: Record<string, unknown> = {};
  for (const [k, raw] of Object.entries(given)) {
    const p = Object.hasOwn(props, k) ? props[k] : undefined;
    const v = raw.trim();
    if (!p || !v) continue;
    const kind = Array.isArray(p.type) ? p.type.find((t) => t !== 'null') : p.type;
    if (kind === 'number' || kind === 'integer') {
      const n = Number(v);
      if (!Number.isFinite(n) || (kind === 'integer' && !Number.isInteger(n))) throw new HttpError(400, `${k}: enter a number`);
      out[k] = n;
    } else if (kind === 'boolean') out[k] = v === 'true';
    else if (kind === 'array') out[k] = v.split(',').map((x) => x.trim()).filter(Boolean);
    else if (kind === 'object') {
      try {
        out[k] = JSON.parse(v);
      } catch {
        throw new HttpError(400, `${k}: this value is not in the right form`);
      }
    } else out[k] = p.enum?.find((e) => String(e) === v) ?? v;
  }
  const missing = ((schema.required ?? []) as string[]).filter((k) => !(k in out));
  if (missing.length) throw new HttpError(400, `Fill in: ${missing.join(', ')}`);
  return out;
}

export interface FetchResult { saved: number; rows: number; already: number; skipped: { name: string; reason: string }[]; notes: string[] }

/**
 * "Get data": what is new goes into the client's Documents and is sorted and read exactly like a file uploaded there,
 * so it reaches the Ledger the usual way. Files stay as they are; plain records become one Excel file.
 */
export async function fetchIntoDocuments(c: FirmContext, id: string, b: { clientId: string; tool: string | null; args: Record<string, string> }): Promise<FetchResult> {
  const r = await load(c, id);
  const [cl] = await c.db((tx) => tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, b.clientId), isNull(clients.archivedAt))));
  if (!cl) throw new HttpError(404, 'Choose a client');
  const t = b.tool ? r.tools.find((x) => x.name === b.tool) : null;
  if (b.tool ? !t : !r.hasFiles) throw new HttpError(400, 'Choose what to get');
  const got = await pull(r.url, r.key, b.tool, t ? toolArgs(t.schema, b.args) : {}).catch(asHttp);

  const res: FetchResult = { saved: 0, rows: 0, already: 0, skipped: [], notes: [...new Set(got.notes)].slice(0, 5) };
  // A claim left behind by a stopped server (no document after 15 minutes) does not block its item for ever.
  await c.db((tx) => tx.delete(mcpItems).where(and(eq(mcpItems.connectionId, id), eq(mcpItems.clientId, cl.id), isNull(mcpItems.documentId), lt(mcpItems.createdAt, new Date(Date.now() - 15 * 60_000)))));

  /** Takes the hashes nobody has taken yet: two "Get data" at once never store the same thing twice. */
  const claim = (hashes: string[]) =>
    c.db(async (tx) => {
      const mine = new Set<string>();
      for (let i = 0; i < hashes.length; i += 1000)
        for (const x of await tx.insert(mcpItems).values(hashes.slice(i, i + 1000).map((hash) => ({ firmId: c.firmId, connectionId: id, clientId: cl.id, hash }))).onConflictDoNothing().returning({ hash: mcpItems.hash })) mine.add(x.hash);
      return mine;
    });
  const store = async (f: PulledFile, hashes: string[]) => {
    const each = async (fn: (part: string[]) => Promise<unknown>) => {
      for (let i = 0; i < hashes.length; i += 1000) await fn(hashes.slice(i, i + 1000));
    };
    const mine = (part: string[]) => and(eq(mcpItems.connectionId, id), eq(mcpItems.clientId, cl.id), inArray(mcpItems.hash, part));
    try {
      const file = new File([new Uint8Array(f.body)], f.name, { type: f.mime ?? '' });
      const documentId = await storeDocument(c.db, { firmId: c.firmId, clientId: cl.id, userId: c.user.id, file });
      await each((part) => c.db((tx) => tx.update(mcpItems).set({ documentId }).where(mine(part))));
      res.saved++;
    } catch (e) {
      await each((part) => c.db((tx) => tx.delete(mcpItems).where(and(mine(part), isNull(mcpItems.documentId))))).catch(() => {});
      throw e;
    }
  };

  for (const f of got.files) {
    if (!f.body.length || f.body.length > MAX_DOCUMENT_BYTES) {
      res.skipped.push({ name: f.name, reason: f.body.length ? 'Larger than 100 MB' : 'Empty file' });
      continue;
    }
    const h = fileHash(f.body);
    const [there] = await c.db((tx) => tx.select({ id: clientDocuments.id }).from(clientDocuments).where(and(eq(clientDocuments.firmId, c.firmId), eq(clientDocuments.clientId, cl.id), eq(clientDocuments.sha256, h))).limit(1));
    if (there || !(await claim([h])).size) res.already++;
    else await store(f, [h]);
  }
  if (got.rows.length) {
    const byHash = new Map<string, Row>(got.rows.map((x) => [rowHash(x), x]));
    const mine = await claim([...byHash.keys()]);
    res.already += byHash.size - mine.size;
    if (mine.size) {
      const fresh = [...byHash].filter(([h]) => mine.has(h));
      const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      const name = `${r.name} - ${t?.title ?? 'data'} ${day}.xlsx`.replace(/[<>:"/\\|?*]+/g, ' ');
      await store({ name, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: await rowsToExcel(fresh.map(([, x]) => x)) }, fresh.map(([h]) => h));
      res.rows = fresh.length;
    }
  }
  await c.db(async (tx) => {
    await tx.update(mcpConnections).set({ lastFetchedAt: new Date() }).where(eq(mcpConnections.id, id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'connection.fetch', entity: 'mcp_connection', entityId: id, meta: { clientId: cl.id, tool: b.tool, saved: res.saved, rows: res.rows, already: res.already } });
  });
  return res;
}
