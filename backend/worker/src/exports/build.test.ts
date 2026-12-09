import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.loadEnvFile(new URL('../../../../.env', import.meta.url));

const { periodRange } = await import('@ledgerlens/core');
const { closeAppDb, exports: exportsTable, withFirm } = await import('@ledgerlens/db');
const { getObject } = await import('@ledgerlens/server');
const { buildExport } = await import('./build');
const { groupActivityCounts } = await import('@ledgerlens/server/export-data');
const { cleanupFirm, ownerDb, seedFirm } = await import('./seed');

const owner = ownerDb();
const created: { firmId: string; userId: string }[] = [];
const tmp = mkdtempSync(join(tmpdir(), 'll-export-test-'));

async function newExport(firmId: string, v: Partial<typeof exportsTable.$inferInsert>) {
  const { start, end } = periodRange('2026-10');
  return withFirm(firmId, async (tx) => {
    const [e] = await tx
      .insert(exportsTable)
      .values({ firmId, scope: 'all_groups', kind: 'zip', periodStart: start, periodEnd: end, ...v })
      .returning();
    return e!.id;
  });
}

async function readXlsx(path: string) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path);
  return wb;
}

/** Ledger data rows start at row 6 (rows 1–3 header block, 4 blank, 5 column headers). */
function ledgerStats(ws: ExcelJS.Worksheet) {
  let rows = 0;
  let totalIn = 0;
  ws.eachRow((row, n) => {
    if (n <= 5) return;
    rows++;
    if (row.getCell(4).value === 'In') totalIn += Math.round(Number(row.getCell(3).value) * 100);
  });
  return { rows, totalIn };
}

let seed: Awaited<ReturnType<typeof seedFirm>>;

beforeAll(async () => {
  seed = await seedFirm(owner.db, {
    includeGroupLink: true,
    groups: [
      { name: '🧵 Ravi / Textiles – Accounts', rows: 40, botIsAdmin: true, inviteCode: 'InviteCodeRavi123' },
      { name: 'Kovai Traders', rows: 25, lidSenders: true },
      { name: 'Kovai Traders', rows: 12 },
      { name: 'Sri Murugan Stores', rows: 5, outOfPeriod: true },
    ],
  });
  created.push(seed);
});

afterAll(async () => {
  for (const c of created) await cleanupFirm(owner.db, c.firmId, c.userId);
  await owner.close();
  await closeAppDb();
});

describe('all-groups ZIP (Gate 5.1–5.4)', () => {
  let files: string[] = [];
  let listing = '';
  let dir = '';

  it('builds a ZIP with distinct sanitized names, _index.xlsx, empty group skipped', async () => {
    const id = await newExport(seed.firmId, {});
    const res = await buildExport(seed.firmId, id);
    expect(res.fileCount).toBe(3);
    const zipPath = join(tmp, res.fileName);
    writeFileSync(zipPath, await getObject(res.fileKey));
    listing = execFileSync('unzip', ['-l', zipPath]).toString();
    console.log(listing);
    dir = join(tmp, 'x');
    execFileSync('unzip', ['-o', '-q', zipPath, '-d', dir]);
    files = readdirSync(dir).sort();
    expect(files).toContain('_index.xlsx');
    const groupFiles = files.filter((f) => f !== '_index.xlsx');
    expect(groupFiles).toHaveLength(3);
    expect(new Set(groupFiles).size).toBe(3);
    for (const f of groupFiles) expect(f).toMatch(/^2026-10_[A-Za-z0-9.\-_]+_[a-z0-9]{4}\.xlsx$/);
    expect(groupFiles.some((f) => f.startsWith('2026-10_Ravi-Textiles-Accounts_'))).toBe(true);
    expect(groupFiles.filter((f) => f.startsWith('2026-10_Kovai-Traders_'))).toHaveLength(2);

    const idx = (await readXlsx(join(dir, '_index.xlsx'))).getWorksheet('Index')!;
    const statuses: Record<string, string> = {};
    idx.eachRow((r, n) => {
      if (n > 3) statuses[String(r.getCell(1).value)] = String(r.getCell(8).value);
    });
    expect(statuses['Sri Murugan Stores']).toMatch(/Skipped/);
  });

  it('row counts and totals in each file equal the app numbers', async () => {
    const counts = await withFirm(seed.firmId, (tx) => groupActivityCounts(tx, seed.firmId, '2026-10'));
    const table: string[] = ['group | app rows | file rows | app total in | file total in'];
    for (const g of counts.filter((c) => c.activity > 0)) {
      const f = files.find((x) => x.endsWith(`_${g.shortId}.xlsx`))!;
      const ws = (await readXlsx(join(dir, f))).getWorksheet('Ledger')!;
      const s = ledgerStats(ws);
      table.push(`${g.groupName} (${g.shortId}) | ${g.rows} | ${s.rows} | ${g.totalInPaise} | ${s.totalIn}`);
      expect(s.rows).toBe(g.rows);
      expect(s.totalIn).toBe(g.totalInPaise);
    }
    console.log(table.join('\n'));
  });

  it('UTR cells are 12-digit strings; links per §11.3', async () => {
    const ravi = files.find((f) => f.startsWith('2026-10_Ravi'))!;
    const wb = await readXlsx(join(dir, ravi));
    const ws = wb.getWorksheet('Ledger')!;
    const header = ws.getRow(5).values as unknown[];
    expect(header.slice(1, 6)).toEqual(['Date', 'Time', 'Amount (₹)', 'Direction', 'UTR']);
    let checked = 0;
    ws.eachRow((r, n) => {
      if (n <= 5) return;
      const utr = r.getCell(5);
      expect(utr.type).toBe(ExcelJS.ValueType.String);
      expect(String(utr.value)).toMatch(/^\d{12}$/);
      const view = r.getCell(17).value as { text: string; hyperlink: string };
      expect(view.text).toBe('View');
      expect(view.hyperlink).toMatch(/\/r\/[A-Za-z0-9]{8}$/);
      expect((r.getCell(18).value as { hyperlink: string }).hyperlink).toMatch(/\/t\/[0-9a-f-]{36}$/);
      expect((r.getCell(15).value as { hyperlink: string }).hyperlink).toMatch(/^https:\/\/wa\.me\/\d+$/);
      checked++;
    });
    expect(checked).toBeGreaterThan(0);
    // Header: bot is admin + setting ON → group invite link.
    const g = ws.getRow(2).getCell(2).value as { hyperlink?: string };
    expect(g.hyperlink).toBe('https://chat.whatsapp.com/InviteCodeRavi123');
    expect((ws.getRow(3).getCell(4).value as { hyperlink: string }).hyperlink).toMatch(/\/ledger\?group=.+&period=2026-10$/);
    for (const name of ['Summary', 'Exceptions', 'Audit trail']) expect(wb.getWorksheet(name)).toBeTruthy();
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 5 });
  });

  it('non-admin group: no invite link; @lid sender: name only, no wa.me', async () => {
    const lidGroup = seed.groups[1]!;
    const f = files.find((x) => x.endsWith(`_${lidGroup.shortId}.xlsx`))!;
    const ws = (await readXlsx(join(dir, f))).getWorksheet('Ledger')!;
    expect(ws.getRow(2).getCell(2).value).toBe('Kovai Traders');
    ws.eachRow((r, n) => {
      if (n > 5) expect(r.getCell(15).value).toBe('Suresh');
    });
  });
});

describe('single-group exports', () => {
  it('group xlsx with setting OFF omits the invite link even for an admin group', async () => {
    const s = await seedFirm(owner.db, { includeGroupLink: false, groups: [{ name: 'Admin Group', rows: 3, botIsAdmin: true, inviteCode: 'Abc' }] });
    created.push(s);
    const id = await newExport(s.firmId, { scope: 'group', kind: 'xlsx', clientGroupId: s.groups[0]!.id });
    const res = await buildExport(s.firmId, id);
    const p = join(tmp, res.fileName);
    writeFileSync(p, await getObject(res.fileKey));
    const ws = (await readXlsx(p)).getWorksheet('Ledger')!;
    expect(ws.getRow(2).getCell(2).value).toBe('Admin Group');
  });

  it('group csv has plain URLs and the UTR as text', async () => {
    const id = await newExport(seed.firmId, { scope: 'group', kind: 'csv', clientGroupId: seed.groups[0]!.id });
    const res = await buildExport(seed.firmId, id);
    const csv = (await getObject(res.fileKey)).toString('utf8');
    expect(res.fileName).toMatch(/\.csv$/);
    expect(csv).toMatch(/\/r\/[A-Za-z0-9]{8}/);
    expect(csv).toMatch(/,33\d{10},/);
  });

  it('client workbook has a Group column', async () => {
    const id = await newExport(seed.firmId, { scope: 'client', kind: 'xlsx', clientId: seed.groups[0]!.clientId });
    const res = await buildExport(seed.firmId, id);
    const p = join(tmp, res.fileName);
    writeFileSync(p, await getObject(res.fileKey));
    const ws = (await readXlsx(p)).getWorksheet('Ledger')!;
    expect(ws.getRow(5).getCell(3).value).toBe('Group');
  });

  it("another firm cannot build or read this firm's export row (RLS)", async () => {
    const other = await seedFirm(owner.db, { groups: [{ name: 'Other', rows: 1 }] });
    created.push(other);
    const id = await newExport(seed.firmId, { scope: 'group', kind: 'xlsx', clientGroupId: seed.groups[0]!.id });
    await expect(buildExport(other.firmId, id)).rejects.toThrow(/not found/);
  });
});
