import { describe, expect, it } from 'vitest';
import { gstPeriod, gstReturnOwner, parseGstJson, sameBusiness } from './gst-json';

describe('GST portal JSON', () => {
  it('GSTR-1: B2B invoices and notes, figures summed from the items exactly', () => {
    const j = {
      gstin: '33AAACL1234F1Z5', fp: '102026',
      b2b: [{ ctin: '33AAKFK5678G1Z2', inv: [{ inum: 'LE/101', idt: '04-10-2026', val: 11800, rchrg: 'N', itms: [{ num: 1, itm_det: { txval: 10000, rt: 18, camt: 900, samt: 900 } }] }] }],
      cdnr: [{ ctin: '33AAKFK5678G1Z2', nt: [{ ntty: 'C', nt_num: 'CN/4', nt_dt: '20-10-2026', val: 1180, itms: [{ itm_det: { txval: 1000, camt: 90, samt: 90 } }] }] }],
    };
    const f = parseGstJson(JSON.stringify(j))!;
    expect(f.form).toBe('GSTR-1');
    expect(f.period).toBe('Oct 2026');
    expect(f.invoices).toEqual([
      expect.objectContaining({ gstin: '33AAKFK5678G1Z2', invoice_no: 'LE/101', date: '04-10-2026', total: '11800', taxable: '10000.00', cgst: '900.00', sgst: '900.00', igst: '', note: false }),
      expect.objectContaining({ invoice_no: 'CN/4', note: true, taxable: '1000.00' }),
    ]);
  });
  it('GSTR-2B: supplier invoices with ITC availability and reverse charge as the portal says', () => {
    const j = { data: { gstin: '33AAACL1234F1Z5', rtnprd: '112026', docdata: {
      b2b: [{ ctin: '33AAAFR1111A1Z1', trdnm: 'Ravi Traders', inv: [
        { inum: 'RT/9', dt: '05-11-2026', val: 5900, rev: 'N', itcavl: 'Y', items: [{ txval: 5000, cgst: 450, sgst: 450 }] },
        { inum: 'RT/10', dt: '06-11-2026', val: 1180, rev: 'Y', itcavl: 'N', items: [{ txval: 1000, igst: 180 }] },
      ] }],
    } } };
    const f = parseGstJson(JSON.stringify(j))!;
    expect(f).toMatchObject({ form: 'GSTR-2B', period: 'Nov 2026' });
    expect(f.invoices[0]).toMatchObject({ party: 'Ravi Traders', invoice_no: 'RT/9', taxable: '5000.00', cgst: '450.00', itc_available: 'yes', reverse_charge: false });
    expect(f.invoices[1]).toMatchObject({ igst: '180.00', itc_available: 'no', reverse_charge: true });
  });
  it('says whose return it is: inside the JSON first, then the portal file name', () => {
    expect(gstReturnOwner('returns_R2B_112026.json', '{"data":{"gstin":"33AAACL1234F1Z5"}}')).toBe('33AAACL1234F1Z5');
    expect(gstReturnOwner('GSTR3B_33AAACL1234F1Z5_102026.pdf')).toBe('33AAACL1234F1Z5');
    expect(gstReturnOwner('GSTR-2B Nov 2026.xlsx')).toBe('');
    expect(sameBusiness('33AAACL1234F1Z5', '29AAACL1234F2Z1')).toBe(true);
    expect(sameBusiness('33AAACL1234F1Z5', '33AAAFR1111A1Z1')).toBe(false);
  });
  it('other JSON is not a GST return', () => {
    expect(parseGstJson('{"hello":1}')).toBeNull();
    expect(parseGstJson('not json')).toBeNull();
    expect(gstPeriod('132026')).toBe('132026');
  });
});
