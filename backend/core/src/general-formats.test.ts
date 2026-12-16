import { describe, expect, it } from 'vitest';
import { isChequeReturn, narrationParts, pickKnownName, purposeHead } from './bank-narration';
import { ignoreReasonFor } from './line-rules';
import { documentEntry } from './document-entries';
import { joinCutWords, type TextCell } from './statement-pdf';
import { readTallyInvoices } from './tally-invoices';

// Made-up businesses and several banks' wording: the rules are about the format, never about one client.
describe('who a bank line names, and why', () => {
  it.each([
    ['NEFT DR-SBIN0001111-KUMARAN LORRY SERVICE-NETBANK, MUM-HDFCH0123456-TRANSPORT CHARGES', 'KUMARAN LORRY SERVICE', 'Transport Charges'],
    ['NEFT CR-KVBL0002101-ANBUTEXTILES-NILA GARMENTS-KVBLH00271922848', 'ANBUTEXTILES', null],
    ['NEFT/IOBAN2231/MEENA STORES/IOBA/OFFICE RENT', 'MEENA STORES', 'Rent'],
    ['UPI/DR/669063389865/A JERIL/SBIN/ajeril@ybl/auditor fees', 'A JERIL', 'Audit Fees'],
    ['TO ONL UPI/DR/512345678901/RAVI/SBIN', 'RAVI', null],
    ['BY ONL NEFT ANAND KUMAR', 'ANAND KUMAR', null],
    ['IMPS-626614784349-ROYAL PAPERS-SIBL-XXXXXXXXXXXX0200-PAY TO ACCOUNT', 'ROYAL PAPERS', null],
    ['59209712422266-TPT-BILL PAYMENT-LOTUS YARNS LLP', 'LOTUS YARNS LLP', null],
    ['CHQ DEP - CTS CLG1 - SERVICE BRANCH: VASAN MILLS :INDUSIND BANK LTD', 'VASAN MILLS', null],
    ['50200022454272:FT - CR - 50200022454272 - BLUEBELL', 'BLUEBELL', null],
  ])('%s', (n, party, head) => {
    const p = narrationParts(n, 'Nila Garments');
    expect(p.party).toBe(party);
    expect(purposeHead(p.purpose)?.name ?? null).toBe(head);
  });
  it('charges named in a payment to someone are not the bank’s own', () => {
    expect(ignoreReasonFor('NEFT DR-SBIN0001111-KUMARAN-NETBANK, MUM-HDFCH0123456-TRANSPORT CHARGES')).toBeNull();
    expect(ignoreReasonFor('NEFT CHARGES INCL GST 2026')).not.toBeNull();
  });
  it('a returned cheque is not a cheque return charge', () => {
    expect(isChequeReturn('CHQ DEP RET- FUNDS INSUFFICIENT')).toBe(true);
    expect(isChequeReturn('CHQ RETURN CHARGES')).toBe(false);
  });
});

describe('which known name it is', () => {
  const known = ['Sri Pooja Yarns', 'Kaveri Granites & Tiles', 'Anbu Textiles and Silks', 'Vasan Mills', 'Vasan Mills Branch-1'];
  it.each([
    ['SRIPOOJAYARNS', 'Sri Pooja Yarns'], ['SHREE POOJA YARNS', 'Sri Pooja Yarns'], ['ANBUTEXTILESANDSILKS', 'Anbu Textiles and Silks'], ['VASAN MILLS', 'Vasan Mills'],
    ['COVAI GRANITES AND TILES', null], ['KAVERI PAINTS', null], ['SRI VINAYAGA CORPORATION', null],
  ])('%s', (n, want) => expect(pickKnownName(n, known)).toBe(want));
});

describe('descriptions cut at a fixed width', () => {
  const head = ['Date', 'Narration', 'Chq./Ref.No.', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'];
  const a = 'NEFT CR-ABCD0001111-LONGNAME TRADING CO', cut = a.length;
  it('joins a cut word, and leaves ordinary wrapping alone', () => {
    const rows = [head], x: (number | null)[] = [null];
    for (let i = 0; i < 4; i++) { rows.push([`0${i + 1}/10/26`, a, '', '', '10.00', '10.00'], ['', 'RPORATION', '', '', '', '']); x.push(72, 72); }
    expect(joinCutWords(rows, x)[1]![1]).toBe(`${a}RPORATION`);
    const loose = rows.map((r, i) => (i % 2 === 1 ? [r[0]!, a.slice(0, cut - i), ...r.slice(2)] : r));
    expect(joinCutWords(loose, x)).toEqual(loose);
  });
});

describe('invoices printed by Tally', () => {
  const c = (...v: [string, number][]): TextCell[] => v.map(([s, x0]) => ({ s, x0, x1: x0 + s.length * 4 }));
  const page = (total: string): TextCell[][] => [
    c(['Tax Invoice', 236]), c(['Nila Garments', 39], ['Invoice No.', 273], ['Dated', 388]), c(['12 Mill Road', 39], ['NG/7', 273], ['3-Aug-26', 388]), c(['GSTIN/UIN: 33AAACN1111A1Z5', 39]),
    c(['Buyer (Bill to)', 39]), c(['Vasan Mills', 39]), c(['GSTIN/UIN', 39], [': 29AAACV2222B1Z3', 113]), c(['State Name', 39], [': Karnataka, Code : 29', 113]),
    c(['Description of Goods', 127], ['HSN/SAC', 300], ['Amount', 448]), c(['Cotton shirts', 39], ['6205', 300], ['1,000.00', 453]), c(['Freight', 236], ['100.00', 468]),
    c(['OUTPUT IGST @ 5%', 203], ['55.00', 468]), c(['Total', 300], [total, 440]), c(['Amount Chargeable (in words)', 39]),
  ];
  it('reads every figure, freight in the value when GST was worked out on it', () => {
    const r = readTallyInvoices([page('₹ 1,155.00')])!;
    expect(r.invoices[0]).toMatchObject({ seller_name: 'Nila Garments', buyer_name: 'Vasan Mills', buyer_gstin: '29AAACV2222B1Z3', invoice_no: 'NG/7', invoice_date: '3-Aug-26', taxable_value: '1100.00', igst: '55.00', total: '1155.00' });
    expect(documentEntry(r.invoices[0]!, 'sales_invoice', { name: 'Nila Garments' }).flags).toEqual([]);
  });
  it('never returns an invoice whose figures do not add up', () => expect(readTallyInvoices([page('₹ 1,255.00')])).toBeNull());
});

describe('a printed round-off of more than a rupee', () => {
  const raw = (round: string, total: string) => ({ seller_name: 'Vasan Mills', seller_gstin: '29AAACV2222B1Z3', buyer_name: 'Nila Garments', buyer_gstin: '33AAACN1111A1Z5', invoice_no: 'V/1', invoice_date: '3-Aug-26', taxable_value: '1000.00', igst: '50.00', cgst: '', sgst: '', cess: '', round_off: round, total, total_printed: true, is_credit_or_debit_note: false, handwritten: false, payment_printed: '', unreadable: [], lines: [], place_of_supply: '', hsn: '', description: 'yarn' }) as never;
  it('is kept when it closes the total exactly, and only then', () => {
    expect(documentEntry(raw('1.50', '1051.50'), 'purchase_bill', { name: 'Nila Garments' })).toMatchObject({ roundOffPaise: 150, flags: [] });
    expect(documentEntry(raw('1.50', '1061.50'), 'purchase_bill', { name: 'Nila Garments' })).toMatchObject({ roundOffPaise: null, flags: ['INVOICE_TAX_MISMATCH'] });
  });
});
