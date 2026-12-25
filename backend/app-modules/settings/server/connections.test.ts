/** Another project connected over MCP: a real MCP server on this PC, the real database and file store. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { clientDocuments, closeAppDb, eq, firms, mcpConnections, mcpItems, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { getObject } from '@ledgerlens/server';

const queued = vi.hoisted(() => [] as { name: string; data: { documentId?: string } }[]);
vi.mock('@ledgerlens/server', async (real) => ({ ...(await real<object>()), enqueue: async (name: string, data: object) => void queued.push({ name, data }) }));

import type { FirmContext } from '../../shared/server/context';
import { connectProject, disconnectProject, fetchIntoDocuments, loadConnections, refreshProject, toolArgs } from './connections';
import { onlyReads } from './mcp/client';
import { fileNameFor, rowsOf, rowsToExcel } from './mcp/items';
import { checkAddress, isPrivateAddress } from './mcp/net';

const KEY = 'test-key-for-this-suite';
let rows: Record<string, unknown>[] = [];
let http: Server;
let url: string;
let firmId: string;
let ownerId: string;
let clientId: string;

function project() {
  const s = new McpServer({ name: 'other', version: '1' });
  s.registerTool('list_invoices', { description: 'Invoices', inputSchema: { month: z.string().optional() } }, async () => ({ content: [{ type: 'text', text: JSON.stringify({ total: rows.length, invoices: rows }) }] }));
  s.registerTool('get_bill_pdf', { inputSchema: {} }, async () => ({ content: [{ type: 'resource', resource: { uri: 'files:///bills/Bill%2012.pdf', mimeType: 'application/pdf', blob: Buffer.from('%PDF-1.4 made up').toString('base64') } }] }));
  s.registerTool('get_nothing', { inputSchema: {} }, async () => ({ content: [{ type: 'text', text: 'No invoices found' }] }));
  s.registerTool('delete_invoice', { inputSchema: {} }, async () => ({ content: [] }));
  s.registerResource('sales.csv', 'files:///sales.csv', { mimeType: 'text/csv' }, async (u) => ({ contents: [{ uri: u.href, mimeType: 'text/csv', text: 'Date,Amount\n2026-10-01,100\n' }] }));
  return s;
}
const ctx = (over: Partial<typeof firms.$inferSelect> = {}) =>
  ({ firmId, user: { id: ownerId, name: 'O', email: 'o@example.test' }, firm: { kind: 'firm', ...over }, db: (fn: never) => withFirm(firmId, fn, { userId: ownerId }) }) as unknown as FirmContext;
const docs = () => withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.clientId, clientId)).orderBy(clientDocuments.createdAt));

beforeAll(async () => {
  vi.stubEnv('MCP_ALLOW_PRIVATE', '1');
  http = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${KEY}`) return void res.writeHead(401).end();
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await project().connect(t as never);
    await t.handleRequest(req, res);
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  ({ firmId, ownerId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Mcp Co', name: 'Mcp Co' }));
});
afterEach(() => vi.stubEnv('MCP_ALLOW_PRIVATE', '1'));
afterAll(async () => {
  vi.unstubAllEnvs();
  http.close();
  await closeAppDb();
});

describe('connecting another project', () => {
  let id: string;
  it('a wrong key is refused and nothing is saved', async () => {
    await expect(connectProject(ctx(), { name: 'Billing', url, key: 'wrong' })).rejects.toThrow('did not accept the key');
    expect((await loadConnections(ctx())).connections).toEqual([]);
  });

  it('is saved with the key encrypted, and offers only what reads', async () => {
    id = await connectProject(ctx(), { name: 'Billing', url, key: KEY });
    const [raw] = await withFirm(firmId, (tx) => tx.select().from(mcpConnections));
    expect(raw!.keyEnc).not.toContain(KEY);
    const seen = await loadConnections(ctx());
    expect(JSON.stringify(seen)).not.toContain(KEY);
    expect(seen.connections[0]).toMatchObject({ name: 'Billing', hasFiles: true, hiddenTools: 1 });
    expect(seen.connections[0]!.tools.map((t) => t.name)).toEqual(['list_invoices', 'get_bill_pdf', 'get_nothing']);
    await expect(connectProject(ctx(), { name: 'Again', url, key: KEY })).rejects.toThrow('already connected');
    await expect(fetchIntoDocuments(ctx(), id, { clientId, tool: 'delete_invoice', args: {} })).rejects.toThrow('Choose what to get');
  });

  it('records become one Excel in Documents, queued to be read; next time only new ones come', async () => {
    rows = [{ invoice_no: 'A-1', party: { name: 'Made Up Stores' }, total: 118 }, { invoice_no: 'A-2', party: { name: 'Sample Mart' }, total: 236 }];
    const get = () => fetchIntoDocuments(ctx(), id, { clientId, tool: 'list_invoices', args: {} });
    expect(await get()).toMatchObject({ saved: 1, rows: 2, already: 0 });
    const [d] = await docs();
    expect(d).toMatchObject({ status: 'uploaded', clientId });
    expect(queued.at(-1)).toMatchObject({ name: 'document-sort', data: { documentId: d!.id } });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await getObject(d!.fileKey)) as never);
    const ws = wb.worksheets[0]!;
    expect((ws.getRow(1).values as unknown[]).slice(1)).toEqual(['Invoice no', 'Party name', 'Total']);
    expect((ws.getRow(3).values as unknown[]).slice(1)).toEqual(['A-2', 'Sample Mart', 236]);

    expect(await get()).toMatchObject({ saved: 0, rows: 0, already: 2 });
    rows.push({ invoice_no: 'A-3', party: { name: 'Sample Mart' }, total: 59 });
    expect(await get()).toMatchObject({ saved: 1, rows: 1, already: 2 });
    // Two presses at once store the new one once.
    rows.push({ invoice_no: 'A-4', party: { name: 'Sample Mart' }, total: 60 });
    const both = await Promise.all([get(), get()]);
    expect(both.reduce((n, r) => n + r.rows, 0)).toBe(1);

    // Deleting the document lets its rows come again.
    await withFirm(firmId, (tx) => tx.delete(clientDocuments).where(eq(clientDocuments.id, d!.id)));
    expect(await get()).toMatchObject({ saved: 1, rows: 2, already: 2 });
  });

  it('files are kept as they are, once', async () => {
    expect(await fetchIntoDocuments(ctx(), id, { clientId, tool: 'get_bill_pdf', args: {} })).toMatchObject({ saved: 1, already: 0 });
    expect((await docs()).at(-1)).toMatchObject({ fileName: 'Bill 12.pdf', mime: 'application/pdf' });
    expect(await fetchIntoDocuments(ctx(), id, { clientId, tool: 'get_bill_pdf', args: {} })).toMatchObject({ saved: 0, already: 1 });
    expect(await fetchIntoDocuments(ctx(), id, { clientId, tool: null, args: {} })).toMatchObject({ saved: 1 });
    expect((await docs()).at(-1)).toMatchObject({ fileName: 'sales.csv' });
  });

  it('a plain sentence is shown, not saved', async () => {
    expect(await fetchIntoDocuments(ctx(), id, { clientId, tool: 'get_nothing', args: {} })).toMatchObject({ saved: 0, notes: ['No invoices found'] });
  });

  it('a User login and another company cannot reach it', async () => {
    const user = ctx({ kind: 'user' });
    await expect(loadConnections(user)).rejects.toMatchObject({ status: 404 });
    await expect(connectProject(user, { name: 'x', url })).rejects.toMatchObject({ status: 404 });
    await expect(fetchIntoDocuments(user, id, { clientId, tool: 'list_invoices', args: {} })).rejects.toMatchObject({ status: 404 });
    const other = await makeFirm();
    const theirs = { ...ctx(), firmId: other.firmId, db: (fn: never) => withFirm(other.firmId, fn) } as unknown as FirmContext;
    await expect(refreshProject(theirs, id)).rejects.toMatchObject({ status: 404 });
    expect(await withFirm(other.firmId, (tx) => tx.select().from(mcpConnections))).toEqual([]);
    expect(await withFirm(other.firmId, (tx) => tx.select().from(mcpItems))).toEqual([]);
  });

  it('on a shared server a saved private address is refused too', async () => {
    vi.stubEnv('MCP_ALLOW_PRIVATE', '');
    await expect(connectProject(ctx(), { name: 'x', url: 'https://localhost/mcp' })).rejects.toThrow('private network');
    await expect(refreshProject(ctx(), id)).rejects.toThrow();
  });

  it('disconnecting keeps the documents', async () => {
    const before = (await docs()).length;
    await disconnectProject(ctx(), id);
    expect((await loadConnections(ctx())).connections).toEqual([]);
    expect((await docs()).length).toBe(before);
  });
});

describe('rules', () => {
  it('private addresses', () => {
    vi.stubEnv('MCP_ALLOW_PRIVATE', '');
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', 'fd00::1', 'fe80::1']) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
    expect(checkAddress('https://example.com/mcp')).toEqual({ ok: true, url: 'https://example.com/mcp' });
    for (const bad of ['http://example.com/mcp', 'https://127.0.0.1/mcp', 'https://[::1]/mcp', 'https://2130706433/mcp', 'https://u:p@example.com', 'file:///etc/passwd', 'example']) expect(checkAddress(bad).ok, bad).toBe(false);
  });
  it('records in an answer', () => {
    expect(rowsOf({ data: { invoices: [{ a: 1 }] }, page: 1 })).toEqual([{ a: 1 }]);
    expect(rowsOf({ bill_no: '7', total: 5, items: [{ name: 'x' }] })).toHaveLength(1);
    expect(rowsOf({ invoices: [], total: 0 })).toEqual([]);
    expect(rowsOf({ success: true })).toEqual([]);
  });
  it('a date with a time is written as the Indian date', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await rowsToExcel([{ a: '2026-11-05T18:30:00.000Z', b: '2026-11-08T00:00:00Z', c: '2026-11-09T10:00:00', d: 'A-1' }])) as never);
    expect((wb.worksheets[0]!.getRow(2).values as unknown[]).slice(1)).toEqual(['2026-11-06', '2026-11-08', '2026-11-09', 'A-1']);
  });
  it('reading tools only', () => {
    expect(['list_invoices', 'getBills', 'export-ledger'].every((name) => onlyReads({ name }))).toBe(true);
    expect(['create_invoice', 'get_and_delete', 'sync'].some((name) => onlyReads({ name }))).toBe(false);
    expect(onlyReads({ name: 'get_x', annotations: { readOnlyHint: false } })).toBe(false);
  });
  it('names and values', () => {
    expect(fileNameFor('../../etc/x', 'application/pdf', 'f')).toBe('x.pdf');
    const schema = { properties: { page: { type: 'integer' }, from: { type: 'string' } }, required: ['from'] };
    expect(toolArgs(schema, { page: '2', from: '2026-10-01', other: 'x' })).toEqual({ page: 2, from: '2026-10-01' });
    expect(() => toolArgs(schema, { page: '2' })).toThrow('Fill in: from');
  });
});
