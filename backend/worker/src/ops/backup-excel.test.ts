/** View in Excel: a real backup is made, locked, opened in a spare database and written to a workbook. */
import { afterAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { closeAppDb, clients, eq } from '@ledgerlens/db';
import { encryptBackup, pgDump, saveExcelCopy, takeExcelCopy, withRestoredBackup } from '@ledgerlens/db/backup';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { SHEETS, writeWorkbook } from './backup-excel';
import { closeOpsDb, opsDb } from './runs';

afterAll(async () => {
  await closeOpsDb();
  await closeAppDb();
});

it('opens a backup in Excel: every sheet is there, the data is right and the spare database is gone', async () => {
  const { firmId } = await makeFirm();
  const { clientId } = await makeGroup(firmId);
  const name = `Excel ${randomUUID().slice(0, 8)}`;
  await opsDb().update(clients).set({ name }).where(eq(clients.id, clientId));
  const dir = await mkdtemp(join(tmpdir(), 'll-excel-test-'));
  try {
    const file = join(dir, 'x.xlsx');
    const url = process.env.DATABASE_ADMIN_URL!;
    let spare = '';
    const counts = await withRestoredBackup(url, encryptBackup(await pgDump(url)), (sql, db) => {
      spare = db;
      return writeWorkbook(sql, file);
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(file);
    expect(book.worksheets.map((w) => w.name)).toEqual(SHEETS.map((s) => s.name));
    const names: unknown[] = [];
    book.getWorksheet('Clients')!.eachRow((r) => names.push(r.getCell(2).value));
    expect(names).toContain(name);
    expect(counts.Clients).toBe(names.length - 1);
    const left = (await opsDb().execute(`select 1 from pg_database where datname = '${spare}'`)) as unknown as unknown[];
    expect(left).toHaveLength(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 240_000);

it('never selects a password, key or token', () => {
  for (const s of SHEETS) expect(s.query).not.toMatch(/password|_enc\b|token|secret|hash/i);
});

it('an Excel copy can be taken once', async () => {
  const name = `test-${randomUUID()}`;
  await saveExcelCopy(name, Buffer.from('sheet'));
  expect((await takeExcelCopy(name))?.toString()).toBe('sheet');
  expect(await takeExcelCopy(name)).toBeNull();
});
