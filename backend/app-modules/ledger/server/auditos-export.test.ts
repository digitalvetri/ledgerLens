import { describe, expect, it } from 'vitest';
import { buildAuditosRows, headFromCaption, suspenseEntries } from '../ui/auditos-export';

describe('headFromCaption', () => {
  it.each([
    ['rent', 'out', 'Rent', 'Indirect Expenses'],
    ['Nov rent paid', 'out', 'Rent', 'Indirect Expenses'],
    ['paid for rent', 'out', 'Rent', 'Indirect Expenses'],
    ['EB bill', 'out', 'Electricity', 'Indirect Expenses'],
    ['salary for Oct', 'out', 'Salary', 'Indirect Expenses'],
    ['sale', 'in', 'Sales', 'Sales Accounts'],
    ['courier to chennai', 'out', 'Courier', 'Indirect Expenses'],
    ['commission', 'in', 'Commission', 'Indirect Incomes'],
    ['office tea snacks', 'out', 'Staff Welfare', 'Indirect Expenses'],
    ['auto to station', 'out', 'Travelling Expenses', 'Indirect Expenses'],
  ] as const)('%s → %s', (caption, dir, name, under) => {
    expect(headFromCaption(caption, dir)).toEqual({ name, under });
  });

  it.each(['', 'paid', 'ok done', 'Inv 2231', '5000', 'advance', 'loan from Ravi', 'gpay sent sir'])('"%s" stays on the party', (c) => {
    expect(headFromCaption(c, 'out')).toBeNull();
  });
});

describe('money out from WhatsApp is an expense', () => {
  const base = { id: 'x', shortId: 'K1', txnAt: '2026-11-10T06:00:00Z', amountPaise: 6_000, utr: null, narration: null, isCash: false, bookAccountId: null, transferId: null, proofs: [] } as const;
  const build = (e: Record<string, unknown>) => buildAuditosRows([{ ...base, ...e } as never], () => 'HDFC Bank');
  it('no bill, no caption → Dr Sundry Expenses (person kept in the note), never a supplier', () => {
    const r = build({ direction: 'out', partyName: 'SAMITHA K', caption: null });
    expect(r.vouchers.map((v) => [v[4], v[5]])).toEqual([['Sundry Expenses', 'dr'], ['HDFC Bank', 'cr']]);
    expect(r.vouchers[0]![7]).toContain('paid to SAMITHA K');
    expect(r.ledgers.map((l) => l[0])).not.toContain('SAMITHA K');
  });
  it('a "purchase" caption on a payment is still an expense (only a purchase bill makes a Purchase voucher)', () => {
    const r = build({ direction: 'out', partyName: 'Ravi', caption: 'purchase' });
    expect(r.vouchers.map((v) => [v[1], v[4]])).toEqual([['Payment', 'Sundry Expenses'], ['Payment', 'HDFC Bank']]);
  });
  it('caption "tea" → Staff Welfare; "advance" keeps it on the person', () => {
    expect(build({ direction: 'out', partyName: 'A Jeril', caption: 'tea' }).vouchers[0]![4]).toBe('Staff Welfare');
    expect(build({ direction: 'out', partyName: 'A Jeril', caption: 'advance' }).vouchers[0]![4]).toBe('A Jeril');
  });
});

describe('accounting treatment (the firm\'s examples)', () => {
  const at = (d: string) => `${d}T06:00:00Z`;
  const e = (o: Record<string, unknown>) => ({ id: String(o.id ?? Math.random()), shortId: String(o.id ?? 'X'), txnAt: at(String(o.d ?? '2026-11-10')), utr: null, narration: null, isCash: false, bookAccountId: 'b', transferId: null, proofs: [], source: 'screenshot', caption: null, ...o }) as never;
  const bill = (kind: string, extra: Record<string, unknown> = {}) => ({ kind, billNo: 'B1', partyGstin: null, taxablePaise: null, cgstPaise: null, sgstPaise: null, igstPaise: null, ...extra });
  const vouchers = (entries: never[]) => {
    const r = buildAuditosRows(entries, () => 'HDFC Bank');
    const by = new Map<string, string[]>();
    for (const v of r.vouchers) by.set(v[0]!, [...(by.get(v[0]!) ?? []), `${v[1]}: ${v[5]} ${v[4]} ${v[6]}`]);
    return { lines: Object.fromEntries([...by].map(([k, l]) => [k, l.sort()])), r };
  };

  it('reverse charge: supplier owed the value only; GST is both input credit and a liability', () => {
    const { lines } = vouchers([e({ id: 'R', source: 'bill', direction: 'out', amountPaise: 118_000, partyName: 'Transporter', bill: bill('purchase', { taxablePaise: 100_000, cgstPaise: 9_000, sgstPaise: 9_000, reverseCharge: true }) })]);
    expect(lines.R).toEqual(['Purchase: cr GST Payable on Reverse Charge 180.00', 'Purchase: cr Transporter 1000.00', 'Purchase: dr Input CGST 90.00', 'Purchase: dr Input SGST 90.00', 'Purchase: dr Purchases 1000.00'].sort());
  });

  it('cess goes to its own input ledger, not into the purchase value', () => {
    const { lines } = vouchers([e({ id: 'C', source: 'bill', direction: 'out', amountPaise: 133_000, partyName: 'Car Dealer', bill: bill('purchase', { taxablePaise: 100_000, igstPaise: 28_000, cessPaise: 5_000 }) })]);
    expect(lines.C).toContain('Purchase: dr Input Cess 50.00');
    expect(lines.C).toContain('Purchase: dr Purchases 1000.00');
  });

  it('a valid party GSTIN is carried to the party ledger', () => {
    const { r } = vouchers([e({ id: 'G', source: 'bill', direction: 'in', amountPaise: 118_000, partyName: 'Kumar Yarns', bill: bill('sale', { partyGstin: '33AAKFK5678G1Z2', taxablePaise: 100_000, cgstPaise: 9_000, sgstPaise: 9_000 }) })]);
    expect(r.ledgers.find((l) => l[0] === 'Kumar Yarns')![4]).toBe('33AAKFK5678G1Z2');
  });

  it('credit purchase, supplier payment, credit sale, customer receipt, rent', () => {
    const { lines } = vouchers([
      e({ id: 'P', source: 'bill', direction: 'out', amountPaise: 1_000_000, partyName: 'Ravi Traders', bill: bill('purchase') }),
      e({ id: 'PAY', direction: 'out', amountPaise: 1_000_000, partyName: 'RAVI TRADERS', d: '2026-11-12' }),
      e({ id: 'S', source: 'bill', direction: 'in', amountPaise: 1_500_000, partyName: 'Kumar Yarns', bill: bill('sale') }),
      e({ id: 'RCT', direction: 'in', amountPaise: 1_500_000, partyName: 'Kumar Yarns Pvt Ltd', d: '2026-11-13' }),
      e({ id: 'R', direction: 'out', amountPaise: 500_000, partyName: 'Landlord', caption: 'rent' }),
    ]);
    expect(lines.P).toEqual(['Purchase: cr Ravi Traders 10000.00', 'Purchase: dr Purchases 10000.00']);
    expect(lines.PAY).toEqual(['Payment: cr HDFC Bank 10000.00', 'Payment: dr Ravi Traders 10000.00']); // settles the supplier, not an expense
    expect(lines.S).toEqual(['Sales: cr Sales 15000.00', 'Sales: dr Kumar Yarns 15000.00']);
    expect(lines.RCT).toEqual(['Receipt: cr Kumar Yarns 15000.00', 'Receipt: dr HDFC Bank 15000.00']); // settles the customer, not Sales
    expect(lines.R).toEqual(['Payment: cr HDFC Bank 5000.00', 'Payment: dr Rent 5000.00']);
  });

  it('a bank debit with no proof goes to Suspense; once it says "rent" it is Rent (same entry, re-posted)', () => {
    const line = { id: 'BL', source: 'statement', direction: 'out', amountPaise: 450_000, narration: 'TO ONL UPI/DR/412345678901/XYZ ENTERPRISES/SBIN' };
    expect(vouchers([e(line)]).lines.BL).toEqual(['Payment: cr HDFC Bank 4500.00', 'Payment: dr Suspense A/c 4500.00']);
    expect(vouchers([e({ ...line, narration: `${line.narration} rent` })]).lines.BL).toEqual(['Payment: cr HDFC Bank 4500.00', 'Payment: dr Rent 4500.00']);
  });

  it('"Ask client" lists exactly the entries that would go to Suspense', () => {
    const list = [
      e({ id: 'BL', source: 'statement', direction: 'out', amountPaise: 450_000, narration: 'TO ONL UPI/DR/412345678901/XYZ ENTERPRISES/SBIN' }),
      e({ id: 'C1', source: 'statement', direction: 'in', amountPaise: 300_000, narration: 'NEFT SALES RECEIPT UNKNOWN CO' }),
      e({ id: 'CH', source: 'statement', direction: 'out', amountPaise: 1_770, narration: 'SMS CHARGES QTR' }),
      e({ id: 'R', direction: 'out', amountPaise: 500_000, partyName: 'Landlord', caption: 'rent' }),
    ];
    expect(suspenseEntries(list, () => 'HDFC Bank').map((x: { id: string }) => x.id).sort()).toEqual(['BL', 'C1']);
  });

  it('a person explains a Suspense line by naming the party: that party\'s account', () => {
    const line = { id: 'BL', source: 'statement', direction: 'out', amountPaise: 450_000, narration: 'TO ONL UPI/DR/412345678901/XYZ ENTERPRISES/SBIN' };
    expect(vouchers([e({ ...line, partyName: 'XYZ Enterprises' })]).lines.BL).toEqual(['Payment: cr HDFC Bank 4500.00', 'Payment: dr XYZ Enterprises 4500.00']);
  });

  it('a bank credit with no proof is never Sales: Suspense, unless it is a known customer or interest', () => {
    const { lines } = vouchers([
      e({ id: 'C1', source: 'statement', direction: 'in', amountPaise: 300_000, narration: 'NEFT SALES RECEIPT UNKNOWN CO' }),
      e({ id: 'C2', source: 'statement', direction: 'in', amountPaise: 12_000, narration: 'INT.PD:01-10-2026 TO 31-12-2026' }),
    ]);
    expect(lines.C1).toEqual(['Receipt: cr Suspense A/c 3000.00', 'Receipt: dr HDFC Bank 3000.00']);
    expect(lines.C2).toEqual(['Receipt: cr Bank Interest 120.00', 'Receipt: dr HDFC Bank 120.00']);
  });

  it('bank lines that explain themselves: charges, cash withdrawal (Contra), GST challan', () => {
    const { lines } = vouchers([
      e({ id: 'CH', source: 'statement', direction: 'out', amountPaise: 1_770, narration: 'SMS CHARGES QTR' }),
      e({ id: 'ATM', source: 'statement', direction: 'out', amountPaise: 1_000_000, narration: 'ATM WDL 12345 TIRUPPUR' }),
      e({ id: 'GST', source: 'statement', direction: 'out', amountPaise: 250_000, narration: 'GST CHALLAN CPIN 2611330000123' }),
    ]);
    expect(lines.CH).toEqual(['Payment: cr HDFC Bank 17.70', 'Payment: dr Bank Charges 17.70']);
    expect(lines.ATM).toEqual(['Contra: cr HDFC Bank 10000.00', 'Contra: dr Cash 10000.00']);
    expect(lines.GST).toEqual(['Payment: cr HDFC Bank 2500.00', 'Payment: dr GST Payable 2500.00']);
  });

  it('a bank line paying a known supplier settles them', () => {
    const { lines } = vouchers([
      e({ id: 'P', source: 'bill', direction: 'out', amountPaise: 731_600, partyName: 'SRI MURUGAN HARDWARE & CO', bill: bill('purchase') }),
      e({ id: 'BL', source: 'statement', direction: 'out', amountPaise: 731_600, narration: 'TO ONL UPI/DR/512345678901/SRI MURUGAN HARDWARE/SBIN' }),
    ]);
    expect(lines.BL).toEqual(['Payment: cr HDFC Bank 7316.00', 'Payment: dr SRI MURUGAN HARDWARE & CO 7316.00']);
  });

  it('credit note, debit note and a fixed asset bill, with GST', () => {
    const gst = { taxablePaise: 50_000, cgstPaise: 4_500, sgstPaise: 4_500 };
    const { lines } = vouchers([
      e({ id: 'CN', source: 'bill', direction: 'out', amountPaise: 59_000, partyName: 'Kumar Yarns', bill: bill('sale_return', gst) }),
      e({ id: 'DN', source: 'bill', direction: 'in', amountPaise: 59_000, partyName: 'Raj Packaging', bill: bill('purchase_return', gst) }),
      e({ id: 'FA', source: 'bill', direction: 'out', amountPaise: 59_000, partyName: 'Lakshmi Machines', bill: bill('purchase', { ...gst, asset: true, assetName: 'CNC Lathe Machine' }) }),
    ]);
    expect(lines.CN).toEqual(['Credit Note: cr Kumar Yarns 590.00', 'Credit Note: dr Output CGST 45.00', 'Credit Note: dr Output SGST 45.00', 'Credit Note: dr Sales 500.00']);
    expect(lines.DN).toEqual(['Debit Note: cr Input CGST 45.00', 'Debit Note: cr Input SGST 45.00', 'Debit Note: cr Purchases 500.00', 'Debit Note: dr Raj Packaging 590.00']);
    expect(lines.FA).toEqual(['Purchase: cr Lakshmi Machines 590.00', 'Purchase: dr CNC Lathe Machine 500.00', 'Purchase: dr Input CGST 45.00', 'Purchase: dr Input SGST 45.00']);
  });

  it('a bill paid in cash books Cash in the party\'s place (cash sale / purchase / expense), never a debtor or unknown bank', () => {
    const gst = { taxablePaise: 1_532_500, cgstPaise: 38_313, sgstPaise: 38_313 };
    const cash = (o: Record<string, unknown>) => e({ isCash: true, bookAccountId: null, ...o });
    const r = buildAuditosRows([
      cash({ id: 'CM', source: 'bill', direction: 'in', amountPaise: 1_609_100, partyName: 'Walk-in Customer (Cash Sale)', bill: bill('sale', gst) }),
      cash({ id: 'CP', source: 'bill', direction: 'out', amountPaise: 59_000, partyName: 'Raj Packaging', bill: bill('purchase', { taxablePaise: 50_000, cgstPaise: 4_500, sgstPaise: 4_500 }) }),
      cash({ id: 'TEA', source: 'bill', direction: 'out', amountPaise: 38_500, partyName: 'Murugan Tea Stall', narration: 'Tea, Bonda · from H1_tea.png' }),
    ] as never[], (id) => (id ? 'HDFC Bank' : null));
    const by = (k: string) => r.vouchers.filter((v) => v[0] === k).map((v) => `${v[1]}: ${v[5]} ${v[4]} ${v[6]}`).sort();
    expect(by('CM')).toEqual(['Sales: cr Output CGST 383.13', 'Sales: cr Output SGST 383.13', 'Sales: cr Sales 15325.00', 'Sales: dr Cash 16091.00', 'Sales: dr Round Off 0.26'].sort());
    expect(by('CP')).toEqual(['Purchase: cr Cash 590.00', 'Purchase: dr Input CGST 45.00', 'Purchase: dr Input SGST 45.00', 'Purchase: dr Purchases 500.00']);
    expect(by('TEA')).toEqual(['Payment: cr Cash 385.00', 'Payment: dr Staff Welfare 385.00']);
    // The party is named in the narration, but never becomes a debtor / creditor ledger.
    expect(r.vouchers.find((v) => v[0] === 'CM')![7]).toContain('cash from Walk-in Customer (Cash Sale)');
    expect(r.ledgers.map((l) => l[0])).not.toContain('Walk-in Customer (Cash Sale)');
    expect(r.ledgers.map((l) => l[0])).not.toContain('Raj Packaging');
    expect(r.errors).toEqual([]);
  });

  it('a bill paid by UPI / bank stays on the party until the bank payment settles it', () => {
    const { lines } = vouchers([e({ id: 'S', source: 'bill', direction: 'in', amountPaise: 1_500_000, partyName: 'Kumar Yarns', bill: bill('sale') })]);
    expect(lines.S).toEqual(['Sales: cr Sales 15000.00', 'Sales: dr Kumar Yarns 15000.00']);
  });

  it('every voucher balances; one that cannot is reported, never written', () => {
    const { r } = vouchers([e({ id: 'Z', direction: 'out', amountPaise: 0, partyName: 'Nobody' })]);
    expect(r.vouchers).toEqual([]);
    expect(r.errors[0]).toMatch(/does not balance/);
  });
});

describe('six-phases phase 1: accounting correctness', () => {
  const base = { id: 'P', shortId: 'P1', txnAt: '2026-11-10T06:00:00Z', utr: null, narration: null, isCash: false, bookAccountId: 'b', transferId: null, proofs: [], source: 'bill', caption: null } as const;
  const run = (o: Record<string, unknown>, opts: Record<string, unknown> = {}) => buildAuditosRows([{ ...base, ...o } as never], () => 'HDFC Bank', opts);
  const lines = (r: ReturnType<typeof run>) => r.vouchers.map((v) => `${v[5]} ${v[4]} ${v[6]}`).sort();
  const bill = (kind: string, extra: Record<string, unknown> = {}) => ({ kind, billNo: 'N-7', partyGstin: null, taxablePaise: 50_000, cgstPaise: 4_500, sgstPaise: 4_500, igstPaise: null, ...extra });

  it('salary paid from the bank clears Salary Payable when the company runs payroll (no second expense)', () => {
    const r = run({ source: 'statement', direction: 'out', amountPaise: 2_500_000, narration: 'salary for Oct', partyName: null }, { runsPayroll: true });
    expect(lines(r)).toEqual(['cr HDFC Bank 25000.00', 'dr Salary Payable 25000.00']);
  });
  it('salary paid without payroll stays the salary expense', () => {
    const r = run({ source: 'statement', direction: 'out', amountPaise: 2_500_000, narration: 'salary for Oct', partyName: null });
    expect(lines(r)).toEqual(['cr HDFC Bank 25000.00', 'dr Salary 25000.00']);
  });
  it('an expense tax invoice to the client takes its GST as input credit; without that evidence the GST stays in the cost', () => {
    const tax = { partyGstin: '33AAAAA0000A1Z5', taxablePaise: 100_000, cgstPaise: 9_000, sgstPaise: 9_000, igstPaise: null };
    const withItc = run({ direction: 'out', amountPaise: 118_000, partyName: 'Sri Printers', narration: 'printing and stationery', expenseTax: tax });
    expect(lines(withItc)).toContain('dr Input CGST 90.00');
    expect(lines(withItc).some((l) => / 1000\.00$/.test(l) && l.startsWith('dr '))).toBe(true);
    const noEvidence = run({ direction: 'out', amountPaise: 118_000, partyName: 'Sri Printers', narration: 'printing and stationery' });
    expect(lines(noEvidence).some((l) => l.includes('Input'))).toBe(false);
  });
  it('a fixed asset bill goes to its own asset ledger; one that does not name the asset is held', () => {
    const named = run({ direction: 'out', amountPaise: 59_000, partyName: 'Lakshmi Machines', bill: bill('purchase', { asset: true, assetName: 'Dell Laptop Latitude 5440' }) });
    expect(lines(named)).toContain('dr Dell Laptop Latitude 5440 500.00');
    expect(named.ledgers.find((l) => l[0] === 'Dell Laptop Latitude 5440')?.[1]).toBe('Fixed Assets');
    const unnamed = run({ direction: 'out', amountPaise: 59_000, partyName: 'Lakshmi Machines', bill: bill('purchase', { asset: true }) });
    expect(unnamed.vouchers).toEqual([]);
    expect(unnamed.errors[0]).toMatch(/does not print what the asset is/);
  });
  it('a return note settles the original invoice bill-wise; without one it stays on account', () => {
    const against = run({ direction: 'out', amountPaise: 59_000, partyName: 'Kumar Yarns', bill: bill('sale_return', { originalBillNo: 'INV-101' }) });
    expect(against.bills).toEqual([{ key: 'P1', ledger: 'Kumar Yarns', ref: 'INV-101', method: 'against' }]);
    expect(against.vouchers[0]![7]).toContain('against invoice INV-101');
    const onAccount = run({ direction: 'out', amountPaise: 59_000, partyName: 'Kumar Yarns', bill: bill('sale_return') });
    expect(onAccount.bills).toEqual([]);
  });
});

describe('bills with figures that do not add up are held, never forced', () => {
  const base = { id: 'B', shortId: 'B1', txnAt: '2026-11-10T06:00:00Z', utr: null, narration: null, isCash: false, bookAccountId: null, transferId: null, proofs: [], source: 'bill', direction: 'out', partyName: 'Ravi Traders', caption: null } as const;
  const bill = (o: Record<string, unknown>) => ({ kind: 'purchase', billNo: 'R-9', partyGstin: null, taxablePaise: 500_000, cgstPaise: 45_000, sgstPaise: 45_000, igstPaise: null, ...o });
  const build = (amountPaise: number, b: Record<string, unknown>) => buildAuditosRows([{ ...base, amountPaise, bill: bill(b) } as never], () => 'HDFC Bank');
  it('a 50-paise round-off is booked to Round Off', () => {
    const r = build(590_050, {});
    expect(r.errors).toEqual([]);
    expect(r.vouchers.some((v) => v[4] === 'Round Off')).toBe(true);
  });
  it('₹4,100 missing between taxable + GST and the total is not a round-off: held with a reason', () => {
    const r = build(1_000_000, {});
    expect(r.vouchers).toEqual([]);
    expect(r.errors[0]).toMatch(/not a round-off/);
  });
  it('GST read as large as the bill is held, not dropped into Purchases', () => {
    const r = build(90_000, { taxablePaise: null });
    expect(r.vouchers).toEqual([]);
    expect(r.errors[0]).toMatch(/GST read/);
  });
});

describe('bank lines explained by tax challans and loan papers', () => {
  const base = { id: 'x', shortId: 'L1', txnAt: '2026-10-05T06:00:00Z', utr: null, narration: 'NEFT', isCash: false, bookAccountId: null, transferId: null, proofs: [], source: 'statement', partyName: null, caption: null } as const;
  const build = (e: Record<string, unknown>) => buildAuditosRows([{ ...base, ...e } as never], () => 'Test Bank');
  const lines = (r: ReturnType<typeof build>) => r.vouchers.map((v) => [v[4], v[5], v[6]]);

  it('a GST challan payment posts to GST Payable, never Suspense', () => {
    expect(lines(build({ direction: 'out', amountPaise: 1_845_000, toLedger: { name: 'GST Payable', under: 'Duties & Taxes' } })))
      .toEqual([['GST Payable', 'dr', '18450.00'], ['Test Bank', 'cr', '18450.00']]);
  });

  it('an EMI splits into loan principal and interest', () => {
    expect(lines(build({ direction: 'out', amountPaise: 3_331_400, loan: { lender: 'Test Finance', kind: 'emi', principalPaise: 2_331_400, interestPaise: 1_000_000 } })))
      .toEqual([['Test Finance Loan A/c', 'dr', '23314.00'], ['Interest on Loan', 'dr', '10000.00'], ['Test Bank', 'cr', '33314.00']]);
  });

  it('a disbursal: bank + fee + GST on the fee = the loan', () => {
    const r = build({ direction: 'in', amountPaise: 98_820_000, loan: { lender: 'Test Finance', kind: 'disbursal', principalPaise: 100_000_000, feePaise: 1_000_000, feeGstPaise: 180_000 } });
    expect(lines(r)).toEqual([
      ['Test Bank', 'dr', '988200.00'], ['Loan Processing Charges', 'dr', '10000.00'], ['Input CGST', 'dr', '900.00'], ['Input SGST', 'dr', '900.00'], ['Test Finance Loan A/c', 'cr', '1000000.00'],
    ]);
  });

  it('an EMI whose split does not add up is not posted', () => {
    const r = build({ direction: 'out', amountPaise: 3_331_400, loan: { lender: 'Test Finance', kind: 'emi', principalPaise: 2_331_400, interestPaise: 900_000 } });
    expect(r.voucherCount).toBe(0);
    expect(r.errors[0]).toMatch(/EMI .* principal .* interest/);
  });
});

describe("the client's own ledgers for standard heads", () => {
  const books = new Map([
    ['Interest on Term Loan', 'Indirect Expenses'], ['Test Finance Term Loan A/c', 'Loans (Liability)'], ['Electricity Charges', 'Indirect Expenses'], ['Sales Returns', 'Sales Accounts'],
  ].map(([name, under]) => [name!.toLowerCase(), { name: name!, under: under! }]));
  const base = { id: 'x', shortId: 'K1', txnAt: '2026-11-10T06:00:00Z', utr: null, narration: null, caption: null, isCash: false, bookAccountId: null, transferId: null, proofs: [] };
  const names = (e: Record<string, unknown>, opts = {}) => buildAuditosRows([{ ...base, ...e } as never], () => 'HDFC Bank', { booksLedgers: books, ...opts }).vouchers.map((v) => v[4]);
  const emi = { direction: 'out', amountPaise: 3_331_400, loan: { lender: 'Test Finance', kind: 'emi', principalPaise: 2_331_400, interestPaise: 1_000_000 } };
  const note = { source: 'bill', direction: 'out', amountPaise: 1_000, partyName: 'Kumar', bill: { kind: 'sale_return', billNo: 'CN1', taxablePaise: 1_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, partyGstin: null } };

  it('an EMI, an expense and a credit note post to them', () => {
    expect(names(emi)).toEqual(['Test Finance Term Loan A/c', 'Interest on Term Loan', 'HDFC Bank']);
    expect(names({ direction: 'out', amountPaise: 500, partyName: 'Board', caption: 'EB bill' })[0]).toBe('Electricity Charges');
    expect(names(note)).toContain('Sales Returns');
  });
  it('vouchers posted before the client had them are recognised by their standard names (never posted twice)', () => {
    expect(names(emi, { standardNames: true })).toEqual(['Test Finance Loan A/c', 'Interest on Loan', 'HDFC Bank']);
    expect(names(note, { standardNames: true })).toContain('Sales');
  });
});
