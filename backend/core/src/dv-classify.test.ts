import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSheets } from './index';
import { readOpeningBalances } from './trial-balance';
import { classLedgerFor } from './asset-class';

const PACK = join(__dirname, '../../../test-data/Digital-Vetri-Complete-Test-Pack');

describe.skipIf(!existsSync(PACK))('DV pack: supplier vs fixed asset (real creditors opening list)', () => {
  it('a creditor whose name holds an asset word stays a creditor', async () => {
    const [s] = await readSheets(readFileSync(join(PACK, '05_SUPPLIER_OUTSTANDING/creditors opening.xlsx')), 'creditors opening.xlsx');
    const read = readOpeningBalances(s!.rows.map((r) => r.map((c) => String(c ?? ''))), { defaultGroup: 'Sundry Creditors' });
    const ccp = read.rows.find((r) => /coimbatore computers/i.test(r.ledger));
    expect(ccp?.group).toBe('Sundry Creditors');
    expect(read.rows.every((r) => r.group === 'Sundry Creditors')).toBe(true);
  });
});

describe('asset → the client\'s class ledger', () => {
  const fa = [{ name: 'Computers & Peripherals' }, { name: 'Furniture & Fixtures' }, { name: 'Accumulated Depreciation - Computers' }];
  it('picks the one class ledger the asset words name', () => {
    expect(classLedgerFor('Business laptop', fa)?.name).toBe('Computers & Peripherals');
    expect(classLedgerFor('Laser printer (network, A4)', fa)?.name).toBe('Computers & Peripherals');
    expect(classLedgerFor('Workstations & chairs (4 sets)', fa)?.name).toBe('Furniture & Fixtures');
  });
  it('never guesses: no class word, two classes, or two ledgers of the class', () => {
    expect(classLedgerFor('Water cooler', fa)).toBeUndefined();
    expect(classLedgerFor('Computer table', fa)).toBeUndefined();
    expect(classLedgerFor('Business laptop', [...fa, { name: 'Computers - Branch' }])).toBeUndefined();
  });
});

describe('Tally sub-groups → their parent group', () => {
  it('maps the sub-groups a ledger master prints', async () => {
    const { parentGroupOf } = await import('./trial-balance');
    expect(parentGroupOf('Reserves & Surplus')).toBe('Capital Account');
    expect(parentGroupOf('Provisions / Outstanding')).toBe('Current Liabilities');
    expect(parentGroupOf('Deposits (Asset)')).toBe('Current Assets');
    expect(parentGroupOf('Loans & Advances (Asset)')).toBe('Current Assets');
    expect(parentGroupOf('Sundry Debtors')).toBeNull();
  });
});

describe.skipIf(!existsSync(PACK))('DV pack: a sales register is not a party master', () => {
  it('the real sales register (Customer + GSTIN + tax columns) is not a master list', async () => {
    const { isPartyMaster } = await import('./master-sheets');
    const sheets = await readSheets(readFileSync(join(PACK, '06_SALES/sales register oct nov.xlsx')), 'sales register oct nov.xlsx');
    expect(isPartyMaster(sheets)).toBe(false);
  });
});
