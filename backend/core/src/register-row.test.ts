import { describe, expect, it } from 'vitest';
import { registerRows } from './register-row';

const HEAD = ['Date', 'Invoice No', 'Name', 'Project Name', 'Taxable Value', 'IGST', 'Total', ''];
const sales = { name: 'Sales', rows: [
  ['Palm Traders'], HEAD,
  ['07/06/2026', 'A/007', '', 'Trial', '1000', '180', '1180', 'late'],
  ['08/06/2026', 'A/008', 'Cedar', '', '500', '90', '500'],
  ['09/06/2026', 'A/009', 'Neem', '', '700', '', '700'],
  ['10/06/2026', 'A/009', 'Neem', '', '900', '', '900'],
  ['11/06/2026', '', 'Oak', '', '50', '', '50'],
] };
const find = (e: { no?: string | null; date?: string | null; paise?: number | null }, flags: string[] = []) => registerRows([{ name: 'Cover', rows: [['About']] }, sales], { no: null, date: null, paise: null, ...e }, flags);

describe('the register row of an entry', () => {
  it('every column with its heading, the missing name marked', () => {
    const [r, more] = find({ no: 'a-007' }, ['PARTY_MISSING']);
    expect(more).toBeUndefined();
    expect(r!.sheet).toBe('Sales');
    expect(r!.cells.map((c) => [c.heading, c.value])).toEqual([['Date', '07/06/2026'], ['Invoice No', 'A/007'], ['Name', ''], ['Project Name', 'Trial'], ['Taxable Value', '1000'], ['IGST', '180'], ['Total', '1180'], ['Column H', 'late']]);
    expect(r!.cells.filter((c) => c.check).map((c) => c.heading)).toEqual(['Name']);
  });
  it('a mismatch marks the figures', () => expect(find({ no: 'A/008' }, ['INVOICE_TAX_MISMATCH'])[0]!.cells.filter((c) => c.check).map((c) => c.heading)).toEqual(['Taxable Value', 'IGST', 'Total']));
  it('one number on two rows: told apart by amount; when nothing tells, both', () => {
    expect(find({ no: 'A/009', paise: 900_00 }).map((r) => r.cells[0]!.value)).toEqual(['10/06/2026']);
    expect(find({ no: 'A/009' })).toHaveLength(2);
  });
  it('no number, or one corrected since: amount and date together, else nothing', () => {
    expect(find({ date: '2026-06-11', paise: 50_00 })[0]!.cells[2]!.value).toBe('Oak');
    expect(find({ no: 'A/800', date: '2026-06-08', paise: 500_00 })[0]!.cells[1]!.value).toBe('A/008');
    expect(find({ paise: 50_00 })).toEqual([]);
    expect(find({ no: 'Z/1' })).toEqual([]);
  });
});
