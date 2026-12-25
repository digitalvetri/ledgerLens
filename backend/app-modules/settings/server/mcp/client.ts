import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { McpTool } from '@ledgerlens/db';
import { mcpFetch } from './net';
import { takeResource, takeToolResult, type Pulled } from './items';

export const MAX_FILES = 200;
const MAX_PAGES = 50;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const OPTS = { timeout: 60_000, maxTotalTimeout: 120_000 };

export class McpError extends Error {}

/** The reason in plain words; never carries the key. */
function plain(e: unknown): McpError {
  if (e instanceof McpError) return e;
  const x = e as { code?: unknown; message?: string; cause?: { code?: string; message?: string } };
  const all = `${x?.code ?? ''} ${x?.message ?? ''} ${x?.cause?.code ?? ''} ${x?.cause?.message ?? ''}`;
  if (x?.code === 401 || x?.code === 403 || /\b(401|403)\b|unauthori[sz]ed|forbidden/i.test(all)) return new McpError('The other project did not accept the key. Check the key and try again.');
  if (/EPRIVATE|private address|private network/i.test(all)) return new McpError('This address is inside a private network. Use the project’s public https address.');
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|UND_ERR|fetch failed/i.test(all)) return new McpError('Could not reach the other project. Check the address and that the project is running.');
  if (/timed? ?out/i.test(all)) return new McpError('The other project took too long to answer. Try again.');
  if (x?.code === 404 || x?.code === 405 || /\b(404|405)\b/.test(all)) return new McpError('There is no MCP at this address. Check the address (it often ends with /mcp).');
  return new McpError(`The other project could not answer: ${(x?.message ?? 'unknown problem').replace(/\s+/g, ' ').slice(0, 200)}`);
}

async function open(url: string, key: string | null): Promise<Client> {
  const requestInit: RequestInit = key ? { headers: { authorization: `Bearer ${key}` } } : {};
  const make = () => new Client({ name: 'LedgerLens', version: '1.0.0' });
  const first = make();
  try {
    await first.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit, fetch: mcpFetch }) as never, OPTS);
    return first;
  } catch (e) {
    await first.close().catch(() => {});
    // Older projects only have the SSE kind of MCP: they answer the new kind with 400 / 404 / 405.
    const code = (e as { code?: number }).code;
    if (code !== 400 && code !== 404 && code !== 405) throw e;
    const old = make();
    try {
      await old.connect(new SSEClientTransport(new URL(url), { requestInit, fetch: mcpFetch }) as never, OPTS);
      return old;
    } catch {
      await old.close().catch(() => {});
      throw e;
    }
  }
}

async function withProject<T>(url: string, key: string | null, fn: (c: Client) => Promise<T>): Promise<T> {
  let c: Client | undefined;
  try {
    c = await open(url, key);
    return await fn(c);
  } catch (e) {
    throw plain(e);
  } finally {
    await c?.close().catch(() => {});
  }
}

const READS = /^(get|list|search|find|fetch|read|export|download|show|view|query|lookup)(?![a-z])/i;
/** LedgerLens only takes data: a tool is offered only when it says it reads, or its name does and nothing says otherwise. */
export function onlyReads(t: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }): boolean {
  if (t.annotations?.readOnlyHint !== undefined) return t.annotations.readOnlyHint;
  if (t.annotations?.destructiveHint) return false;
  const words = t.name.replace(/([a-z\d])([A-Z])/g, '$1_$2').split(/[^A-Za-z\d]+/).filter(Boolean);
  if (words.some((w) => /^(delete|remove|create|update|send|set|add|edit|write|post|cancel|approve|pay|clear|reset)$/i.test(w))) return false;
  return words.some((w) => READS.test(w));
}

export interface Offer { tools: McpTool[]; hiddenTools: number; hasFiles: boolean }

async function offerOf(c: Client): Promise<Offer> {
  const can = c.getServerCapabilities();
  const tools: McpTool[] = [];
  let hiddenTools = 0;
  if (can?.tools) {
    let cursor: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const r = await c.listTools(cursor ? { cursor } : undefined, OPTS);
      for (const t of r.tools) {
        if (onlyReads(t)) tools.push({ name: t.name, title: (t.title ?? t.annotations?.title ?? t.name).slice(0, 120), description: t.description?.slice(0, 400) ?? null, schema: t.inputSchema as Record<string, unknown> });
        else hiddenTools++;
      }
      if (!(cursor = r.nextCursor)) break;
    }
  }
  const hasFiles = !!can?.resources && (await c.listResources(undefined, OPTS)).resources.length > 0;
  return { tools, hiddenTools, hasFiles };
}

/** Connects and asks what the project offers. */
export const readOffer = (url: string, key: string | null) => withProject(url, key, offerOf);

/** Gets the data of one tool, or (tool = null) every file the project shares. */
export function pull(url: string, key: string | null, tool: string | null, args: Record<string, unknown>): Promise<Pulled> {
  return withProject(url, key, async (c) => {
    const out: Pulled = { files: [], rows: [], notes: [] };
    let links: { uri: string; name: string | null }[] = [];
    if (tool) {
      // Asked again now: the tool may have changed since it was connected.
      const t = (await offerOf(c)).tools.find((x) => x.name === tool);
      if (!t) throw new McpError('The other project no longer offers this. Press Refresh and choose again.');
      const pages = 'cursor' in ((t.schema.properties as object | undefined) ?? {});
      let cursor: string | undefined;
      const seen = new Set<string>();
      for (let i = 0; i < MAX_PAGES; i++) {
        const r = (await c.callTool({ name: tool, arguments: { ...args, ...(cursor ? { cursor } : {}) } }, undefined, OPTS)) as { isError?: boolean; content?: unknown; structuredContent?: unknown };
        if (r.isError) throw new McpError(`The other project said: ${((r.content as { text?: string }[])?.find((x) => x.text)?.text ?? 'it could not give this data').slice(0, 300)}`);
        links.push(...takeToolResult(out, r, t.title));
        const next = nextCursor(r);
        if (next && !pages) out.notes.push('The other project has more data than it sent in one go.');
        if (!next || !pages || seen.has(next)) break;
        seen.add((cursor = next));
        if (i === MAX_PAGES - 1) out.notes.push('Only the first part was taken. Press Get data with a smaller period for the rest.');
      }
    } else {
      let cursor: string | undefined;
      for (let i = 0; i < MAX_PAGES; i++) {
        const r = await c.listResources(cursor ? { cursor } : undefined, OPTS);
        links.push(...r.resources.map((x) => ({ uri: x.uri, name: x.name ?? null })));
        if (!(cursor = r.nextCursor)) break;
      }
    }
    if (links.length > MAX_FILES) {
      out.notes.push(`Only the first ${MAX_FILES} of ${links.length} files were taken.`);
      links = links.slice(0, MAX_FILES);
    }
    let bytes = out.files.reduce((n, f) => n + f.body.length, 0);
    for (const l of links) {
      const before = out.files.length;
      for (const x of (await c.readResource({ uri: l.uri }, OPTS)).contents) takeResource(out, x as never, l.name);
      bytes += out.files.slice(before).reduce((n, f) => n + f.body.length, 0);
      if (bytes > MAX_TOTAL_BYTES) throw new McpError('These files are larger than 200 MB together. Take a smaller part at a time.');
    }
    return out;
  });
}

function nextCursor(r: { structuredContent?: unknown; content?: unknown }): string | null {
  const look = (v: unknown): string | null => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    for (const [k, x] of Object.entries(v)) if (/^next_?cursor$/i.test(k) && typeof x === 'string' && x) return x;
    const o = v as Record<string, unknown>;
    return look(o.pagination ?? o.meta ?? null);
  };
  if (r.structuredContent) return look(r.structuredContent);
  for (const c of (r.content ?? []) as { text?: string }[]) {
    try {
      const n = c.text && look(JSON.parse(c.text));
      if (n) return n;
    } catch {
      /* plain text */
    }
  }
  return null;
}
