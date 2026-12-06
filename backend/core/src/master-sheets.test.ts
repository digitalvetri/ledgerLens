import { describe, expect, it } from 'vitest';
import { companyProfile, isPartyMaster } from './master-sheets';
import { clientNameMatches } from './extraction/bill';

describe('master sheets', () => {
  it('reads a company profile (Field | Value) with its GSTIN', () => {
    const rows = [['Field', 'Value'], ['Name', 'DIGITAL VETRI'], ['State', 'Tamil Nadu (33)'], ['GSTIN (TEST ONLY)', '33AAKFD7310T1ZQ'], ['PAN', 'AAKFD7310T']];
    expect(companyProfile([{ rows }])).toEqual({ name: 'DIGITAL VETRI', gstin: '33AAKFD7310T1ZQ', state: 'Tamil Nadu (33)' });
  });
  it('a table or a profile without a valid GSTIN is not a company profile', () => {
    expect(companyProfile([{ rows: [['Name', 'X Traders'], ['GSTIN', 'not a gstin']] }])).toBeNull();
    expect(companyProfile([{ rows: [['Ledger', 'Group', 'Opening', 'Dr/Cr', 'Note'], ['Name', '33AAKFD7310T1ZQ', 1, 'Dr', '']] }])).toBeNull();
  });
  it('tells a party master (names + GSTINs, no amounts) from an outstanding list', () => {
    const master = [['Code', 'Name', 'GSTIN (test)', 'State', 'Credit days'], ['C01', 'Kovai Textiles', '33AABCK4821M1Z7', 'TN', 30]];
    const outstanding = [['Customer', 'GSTIN', 'Invoice', 'Amount'], ['Kovai Textiles', '33AABCK4821M1Z7', 'DV/1', 1000]];
    expect(isPartyMaster([{ rows: master }])).toBe(true);
    expect(isPartyMaster([{ rows: outstanding }])).toBe(false);
  });
  it("a firm's bracketed note on the client's name does not hide the client on its own documents", () => {
    expect(clientNameMatches('DIGITAL VETRI', 'Digital Vetri (Coimbatore)')).toBe(true);
    expect(clientNameMatches('Digital Vetri', 'Digital Vetri')).toBe(true);
    expect(clientNameMatches('Kovai Textiles', 'Digital Vetri (Coimbatore)')).toBe(false);
  });
});
