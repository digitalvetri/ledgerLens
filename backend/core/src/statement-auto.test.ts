import { describe, expect, it } from 'vitest';
import { readStatement } from './statement';
import { autoReadStatement, printedOpeningPaise } from './statement-auto';

const csv = (s: string) => readStatement(Buffer.from(s), 'x.csv');

// The layout HDFC's net-banking CSV download uses: an account preamble (with the opening), then the table.
const HDFC = `\uFEFFHDFC BANK LTD - STATEMENT OF ACCOUNT
Account Name : SAKTHI FABRICS
"Address : 14 Kumaran Road, Tiruppur, Tamil Nadu 641601"
Account No : 50200041287788
Statement Period : 01/11/2026 To 30/11/2026
Opening Balance : 342000.00
""
Date,Narration,Chq/Ref No,Withdrawal,Deposit,Closing Balance
02/11/2026,CASH WDL SELF-CHQ 000227-SAKTHI FABRICS,000227,50000.00,,292000.00
04/11/2026,NEFT DR-SBIN0001207-RAMESH K-SALARY OCT,N3082612481546,18500.00,,273500.00
28/11/2026,INTEREST CREDIT 01/09/26 TO 30/11/26,INT261128,,842.00,274342.00
30/11/2026,SMS ALERT CHARGES 01/09/26-30/11/26,CHG261130,17.70,,274324.30
`;

describe('reading a statement without a saved column layout', () => {
  it('HDFC CSV with a preamble: read by itself, opening from the printed line', async () => {
    const { rows } = await csv(HDFC);
    const r = autoReadStatement(rows)!;
    expect(r).not.toBeNull();
    expect(r.opening).toBe(34_200_000);
    expect(r.closing).toBe(27_432_430);
    expect(r.lines).toHaveLength(4);
    expect(r.headerRow).toBe(8);
    expect(r.columnMap).toMatchObject({ date: 'Date', narration: 'Narration', debit: 'Withdrawal', credit: 'Deposit', balance: 'Closing Balance' });
  });

  it('no printed opening: unwound from the first row (balance + withdrawal − deposit)', async () => {
    const { rows } = await csv(HDFC.replace('Opening Balance : 342000.00\n', ''));
    expect(autoReadStatement(rows)!.opening).toBe(34_200_000);
  });

  it('newest-first statements are read oldest-first', async () => {
    const [head, table] = HDFC.split('Date,Narration');
    const [cols, ...body] = table!.trim().split('\n');
    const { rows } = await csv(`${head}Date,Narration${cols}\n${body.reverse().join('\n')}\n`);
    const r = autoReadStatement(rows)!;
    expect(r.opening).toBe(34_200_000);
    expect(r.lines[0]!.narration).toMatch(/CASH WDL/);
  });

  it('left for a person: balance does not add up, printed opening disagrees, no balance column, or no clear header', async () => {
    expect(autoReadStatement((await csv(HDFC.replace('273500.00', '273600.00'))).rows)).toBeNull();
    expect(autoReadStatement((await csv(HDFC.replace('342000.00', '340000.00'))).rows)).toBeNull();
    const noBal = HDFC.replace(',Closing Balance', '').replace(/,(\d+\.\d\d)\n/g, '\n');
    expect(autoReadStatement((await csv(noBal)).rows)).toBeNull();
    expect(autoReadStatement((await csv('a,b,c\n1,2,3\n')).rows)).toBeNull();
  });
});

describe('printedOpeningPaise', () => {
  it('reads the common shapes; Dr is an overdraft', () => {
    expect(printedOpeningPaise([['Opening Balance : 342000.00']])).toBe(34_200_000);
    expect(printedOpeningPaise([['Opening Balance', '', '1,25,000.50']])).toBe(12_500_050);
    expect(printedOpeningPaise([['Opening Bal. Rs. 5,000.00 Dr']])).toBe(-500_000);
    expect(printedOpeningPaise([['Statement of account'], ['Date', 'Narration']])).toBeNull();
  });
});
