import { describe, expect, it } from 'vitest';
import { parseAssetSheet } from './asset-sheet';

const sheet = (rows: unknown[][]) => [{ name: 'Register', rows }];

describe('a fixed asset register spreadsheet is read from its own columns', () => {
  it('copies name, block, cost, life, accumulated depreciation and status', () => {
    const f = parseAssetSheet(sheet([
      ['SLM, monthly; month of purchase counts'],
      ['Asset ID', 'Description', 'Block', 'Put to use', 'Cost', 'Life (months)', 'Acc dep 30-09-2026', 'Status'],
      ['A1', 'Laser printer', 'Computers', '01/12/2024', 40000, 36, 24444.42, 'Sold 20/11/2026'],
      ['', 'Total', '', '', 40000, '', 24444.42, ''],
    ]))!;
    expect(f).toMatchObject({ as_of: '30-09-2026', method: 'SLM', disposals: [] });
    expect(f.assets).toHaveLength(1);
    expect(f.assets[0]).toMatchObject({ name: 'Laser printer', block: 'Computers', acquired: '01/12/2024', cost: '40000', life_months: '36', acc_dep: '24444.42', status: 'Sold 20/11/2026', depreciation: '' });
  });

  it('turns a life in years into months and keeps printed depreciation apart from the accumulated figure', () => {
    const f = parseAssetSheet(sheet([
      ['Asset name', 'Purchase date', 'Original cost', 'Useful life (years)', 'Depreciation for the year', 'Accumulated depreciation'],
      ['Car', '01-04-2025', '8,00,000', 8, '1,00,000', '1,50,000'],
    ]))!;
    expect(f.method).toBe('');
    expect(f.assets[0]).toMatchObject({ life_months: '96', depreciation: '1,00,000', acc_dep: '1,50,000', cost: '8,00,000' });
  });

  it('leaves any other sheet alone', () => {
    expect(parseAssetSheet(sheet([['Description', 'Qty', 'Rate', 'Cost'], ['Paper', 2, 100, 200]]))).toBeNull();
    expect(parseAssetSheet(sheet([]))).toBeNull();
  });
});
