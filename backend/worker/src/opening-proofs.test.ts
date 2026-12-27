/**
 * Opening balances from the client's own papers when Books already took a bank figure from a later statement
 * (real Postgres + RLS, Redis, S3; no AI: CSV sheets). Made-up client with the shape of a real one: books from
 * 1 April, bank statements only from 1 September.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, auditLog, bankAccounts, bankLines, bankStatements, clientDocuments, closeAppDb, deCompanies, deFinancialYears, deLedgers, deVouchers, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { keys, putObject } from '@ledgerlens/server';
import { booksSync } from './processors/books-sync';
import { enterDocument } from './processors/document-entries';

let firmId = '', ownerId = '', clientId = '';
beforeAll(async () => { ({ firmId, ownerId } = await makeFirm()); });
beforeEach(async () => { ({ clientId } = await makeGroup(firmId, { clientName: `Lotus Tiles ${randomUUID().slice(0, 6)}` })); });
afterAll(() => closeAppDb());

const sync = () => booksSync(firmId, clientId);
const company = async () => (await withFirm(firmId, (tx) => tx.select().from(deCompanies).where(and(eq(deCompanies.clientId, clientId), eq(deCompanies.space, 'auditos')))))[0]!;
const years = async () => (await withFirm(firmId, async (tx) => tx.select().from(deFinancialYears).where(eq(deFinancialYears.tallyCompanyId, (await company()).id)))).map((y) => `${y.startDate}..${y.endDate}`);
const ledgers = async () => { const co = await company(); return withFirm(firmId, (tx) => tx.select().from(deLedgers).where(eq(deLedgers.tallyCompanyId, co.id))); };
/** The openings that are not nil: "1200 dr". */
const openings = async () => Object.fromEntries((await ledgers()).filter((l) => Number(l.openingBalancePaise)).map((l) => [l.name, `${Number(l.openingBalancePaise) / 100} ${l.openingBalanceType}`]));
const vouchers = async () => { const co = await company(); return (await withFirm(firmId, (tx) => tx.select({ id: deVouchers.id }).from(deVouchers).where(eq(deVouchers.tallyCompanyId, co.id)))).length; };
const audits = async (action: string) => { const co = await company(); return withFirm(firmId, (tx) => tx.select().from(auditLog).where(and(eq(auditLog.entityId, co.id), eq(auditLog.action, action)))); };
const doc = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;
const BANK = 'HDFC Bank XX4417';

/** One bank account with a parsed statement: its opening, first day, and one line nobody explained. */
async function statement(opening: number, start: string, o: { last4?: string; line?: boolean } = {}) {
  const last4 = o.last4 ?? '4417';
  return withFirm(firmId, async (tx) => {
    const [had] = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.clientId, clientId), eq(bankAccounts.last4, last4)));
    const acct = had ?? (await tx.insert(bankAccounts).values({ firmId, clientId, kind: 'bank', bankName: 'HDFC Bank', last4, accountMasked: `XXXXXX${last4}` }).returning())[0]!;
    const day = new Date(`${start}T06:30:00Z`);
    const [s] = await tx.insert(bankStatements).values({ firmId, clientId, bankName: 'HDFC Bank', fileKey: `t/${randomUUID()}`, bankAccountId: acct.id, parseStatus: 'parsed', openingBalancePaise: opening * 100, periodStart: day, periodEnd: new Date(day.getTime() + 29 * 86_400_000) } as never).returning();
    if (o.line === false) return acct.id;
    const [l] = await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: acct.id, postedAt: day, narration: 'NEFT DR-SBIN0012345-MERIDIAN BOARDS LLP-BILL PAYMENT', debitPaise: 500_00, creditPaise: 0, lineHash: randomUUID() } as never).returning();
    await tx.insert(transactions).values({ firmId, clientId, shortId: randomUUID().slice(0, 8), amountPaise: 500_00, direction: 'outflow', narration: l!.narration, txnAt: day, reviewState: 'auto_approved', source: 'statement', bankLineId: l!.id, accountId: acct.id } as never);
    return acct.id;
  });
}
/** A cash spend a person approved: it makes the Books company (financial year from 1 April). */
const spend = (day: string) => withFirm(firmId, (tx) => tx.insert(transactions).values({ firmId, clientId, shortId: randomUUID().slice(0, 8), amountPaise: 100_00, direction: 'outflow', partyName: 'Tea Stall', narration: 'Tea', payMode: 'cash', txnAt: new Date(`${day}T06:00:00Z`), reviewState: 'approved', source: 'manual', reviewedBy: 'test' } as never));
async function upload(lines: string[], docType = 'trial_balance', fileName = `sheet ${randomUUID().slice(0, 4)}.csv`) {
  const body = Buffer.from(lines.join('\n')), id = randomUUID(), fileKey = keys.document(firmId, clientId, id, fileName);
  await putObject(fileKey, body, 'text/csv');
  await withFirm(firmId, (tx) => tx.insert(clientDocuments).values({ id, firmId, clientId, fileName, mime: 'text/csv', bytes: body.length, fileKey, sha256: randomUUID(), status: 'sorted', docType, typeSource: 'ai' }));
  await enterDocument(firmId, id);
  return { id, result: (await doc(id)).result! };
}
/** Capital, a loan, a creditor, tax, furniture, a debtor, stock and the bank; `bank` as printed on the sheet. */
const sheet = (asOf: string, bank: number, capital = 300_000 + bank) => [
  `Trial Balance as on ${asOf}`, 'Particulars,Group,Debit,Credit',
  `Asha Capital,Capital Account,,${capital}`, 'Term loan,Loans (Liability),,50000', 'Meridian Boards,Sundry Creditors,,40000', 'TDS Payable,Duties & Taxes,,10000',
  'Furniture,Fixed Assets,60000,', 'Velan Stores,Sundry Debtors,140000,', 'Stock in trade,Stock-in-Hand,200000,', `${BANK},Bank Accounts,${bank},`,
  `Grand Total,,${400_000 + bank},${400_000 + bank}`,
];
const EXPECT = (bank: number) => ({ 'Asha Capital': `${300_000 + bank} cr`, 'Term loan': '50000 cr', 'Meridian Boards': '40000 cr', 'TDS Payable': '10000 cr', Furniture: '60000 dr', 'Velan Stores': '140000 dr', 'Stock in trade': '200000 dr', [BANK]: `${bank} dr` });
/** Books as a real client had them: from 1 April, the bank opening only from a statement of 1 September. */
async function booksFromSeptember() {
  await statement(264_850, '2026-09-01');
  await spend('2026-10-10');
  await sync();
  expect((await company()).booksBeginFrom).toBe('2026-04-01');
  expect(await openings()).toEqual({ [BANK]: '264850 dr' });
}

describe('a bank opening Books took from a statement gives way to the opening sheet', () => {
  it('31 March sheet, another bank figure: every balance is set, the source is kept, later syncs and statements change nothing', async () => {
    await booksFromSeptember();
    const before = await vouchers(), fy = await years();
    const { id, result } = await upload(sheet('31-03-2026', 120_000));
    expect(result.held, result.note).toBeUndefined();
    expect(await openings()).toEqual(EXPECT(120_000));
    expect(result.note).toMatch(/₹1,20,000\.00 from this sheet takes the place of ₹2,64,850\.00 .*starting 1 Sep 2026/);
    expect(result.balances?.asOf).toBe('2026-03-31');
    const [log, ...more] = await audits('company.openings_set');
    expect(more).toHaveLength(0);
    expect(log!.meta).toMatchObject({
      before: { rows: [{ ledger: BANK, paise: 26_485_000, type: 'dr', day: '2026-09-01', from: 'bank statement' }] },
      after: { documentId: id, asOf: '2026-03-31', effectiveFrom: '2026-04-01', rows: expect.arrayContaining([{ ledger: 'Asha Capital', paise: 42_000_000, type: 'cr' }, { ledger: BANK, paise: 12_000_000, type: 'dr' }]) },
    });
    await sync();
    await statement(118_400, '2026-10-01');
    await statement(120_000, '2026-04-01'); // the sheet's own figure, now printed on a statement too
    await statement(99_000, '2026-03-15', { line: false }); // an even earlier one
    await sync();
    expect((await openings())[BANK]).toBe('120000 dr');
    // Bank lines alone still make no voucher, and the year is as it was.
    expect(await vouchers()).toBe(before);
    expect(await years()).toEqual(fy);
    expect((await company()).booksBeginFrom).toBe('2026-04-01');
  });

  it('31 August sheet: carried forward from 1 September; the financial year stays 1 April', async () => {
    await booksFromSeptember();
    const fy = await years();
    expect(fy).toEqual(['2026-04-01..2027-03-31']);
    const { result } = await upload(sheet('31-08-2026', 264_850));
    expect(result.held, result.note).toBeUndefined();
    expect(await openings()).toEqual(EXPECT(264_850));
    const co = await company();
    expect([co.booksBeginFrom, co.fyBeginMonth, await years()]).toEqual(['2026-09-01', 4, fy]);
    expect((await audits('company.openings_set'))[0]!.meta).toMatchObject({ after: { asOf: '2026-08-31', effectiveFrom: '2026-09-01' } });
    expect(result.note).toMatch(/financial year is not changed/);
    await sync();
    expect(await openings()).toEqual(EXPECT(264_850));
  });

  it('31 August sheet whose bank differs from the statement of 1 September: the difference is said', async () => {
    await booksFromSeptember();
    const { result } = await upload(sheet('31-08-2026', 260_920));
    expect((await openings())[BANK]).toBe('260920 dr');
    expect(result.note).toMatch(/same day — the two differ by ₹3,930\.00: check cheques not yet cleared/);
    await sync();
    expect((await openings())[BANK]).toBe('260920 dr');
  });

  it('a month-wise profit in a 31 August sheet is called this year\'s, not last year\'s', async () => {
    await booksFromSeptember();
    const { result } = await upload(['Trial Balance as on 31-08-2026', 'Particulars,Group,Debit,Credit', 'Asha Capital,Capital Account,,210920', 'Sales,Sales Accounts,,80000', 'Rent,Indirect Expenses,26070,', `${BANK},Bank Accounts,264850,`]);
    expect(await openings()).toEqual({ 'Asha Capital': '210920 cr', 'Profit & Loss A/c': '53930 cr', [BANK]: '264850 dr' });
    expect(result.note).toMatch(/this year's profit up to 31 Aug 2026 ₹53,930\.00/);
  });

  it('entries before the sheet\'s day: nothing moves, nothing is set, and it says why', async () => {
    await booksFromSeptember();
    await spend('2026-06-10');
    const { result } = await upload(sheet('31-08-2026', 264_850));
    expect(result.held).toBe(true);
    expect(result.note).toMatch(/1 entry is dated before 1 Sep 2026/);
    expect((await company()).booksBeginFrom).toBe('2026-04-01');
    expect(await openings()).toEqual({ [BANK]: '264850 dr' });
  });

  it('a sheet of another financial year never moves the books into that year', async () => {
    await statement(264_850, '2027-04-05');
    await spend('2027-05-10');
    await sync();
    const co = await company();
    await withFirm(firmId, (tx) => tx.update(deCompanies).set({ booksBeginFrom: '2026-04-01' }).where(eq(deCompanies.id, co.id)));
    const { result } = await upload(sheet('31-03-2027', 120_000));
    expect(result.held).toBe(true);
    expect(result.note).toMatch(/another financial year/);
    expect((await company()).booksBeginFrom).toBe('2026-04-01');
    expect(await openings()).toEqual({ [BANK]: '264850 dr' });
  });

  it('a sheet held for another reason does not move the start date either', async () => {
    await booksFromSeptember();
    const { result } = await upload([...sheet('31-08-2026', 264_850).slice(0, -1), 'Zxqv Blorp,,5,', 'Zxqv Glorp,,,5']);
    expect(result.held).toBe(true);
    expect(result.note).toMatch(/Zxqv Blorp/);
    expect((await company()).booksBeginFrom).toBe('2026-04-01');
    expect(await openings()).toEqual({ [BANK]: '264850 dr' });
  });
});

describe('what a person entered is never written over', () => {
  const log = (action: string, entity: string, entityId: string, meta: object) => withFirm(firmId, (tx) => tx.insert(auditLog).values({ firmId, actorUserId: ownerId, action, entity, entityId, meta } as never));
  const setOpening = async (rupees: number) => { const l = (await ledgers()).find((x) => x.name === BANK)!; await withFirm(firmId, (tx) => tx.update(deLedgers).set({ openingBalancePaise: rupees * 100 } as never).where(eq(deLedgers.id, l.id))); return l.id; };
  const refused = async (now: string) => {
    const { result } = await upload(sheet('31-03-2026', 120_000));
    expect(result.held, result.note).toBe(true);
    expect(result.note).toMatch(/typed or confirmed by a person/);
    expect(await openings()).toEqual({ [BANK]: now });
    expect(await audits('company.openings_set')).toHaveLength(0);
  };
  it('a figure typed on the ledger', async () => { await booksFromSeptember(); await setOpening(111_111); await refused('111111 dr'); });
  it('the statement\'s own figure, once a person confirmed it', async () => {
    await booksFromSeptember();
    await log('tally.ledger_updated', 'TallyLedger', await setOpening(264_850), { after: { opening_given: true, opening_balance_paise: 26_485_000 } });
    await refused('264850 dr');
  });
  it('an opening entered on the bank account (Clients)', async () => {
    const id = await statement(264_850, '2026-09-01');
    await withFirm(firmId, (tx) => tx.update(bankAccounts).set({ openingBalancePaise: 264_850_00, openingDate: '2026-09-01' } as never).where(eq(bankAccounts.id, id)));
    await spend('2026-10-10'); await sync();
    await refused('264850 dr');
  });
  it('openings a person imported from a file', async () => { await booksFromSeptember(); await log('tally.data_imported', 'TallyCompany', (await company()).id, { after: { entity: 'opening_balances', updated: 1 } }); await refused('264850 dr'); });
  it('only renaming a ledger is not confirming its opening', async () => {
    await booksFromSeptember();
    await log('tally.ledger_updated', 'TallyLedger', await setOpening(264_850), { after: { opening_given: false } });
    expect((await upload(sheet('31-03-2026', 120_000))).result.held).toBeUndefined();
    expect((await openings())[BANK]).toBe('120000 dr');
  });
});

describe('nothing twice, nothing invented', () => {
  it('the same sheet again, and the same balances as another file: one set of openings', async () => {
    await booksFromSeptember();
    await upload(sheet('31-03-2026', 120_000));
    const count = (await ledgers()).length;
    const again = await upload(sheet('31-03-2026', 120_000));
    expect(again.result.note).toMatch(/^Already set/);
    expect(await openings()).toEqual(EXPECT(120_000));
    expect((await ledgers()).length).toBe(count);
    expect(await audits('company.openings_set')).toHaveLength(1);
    // Names written a little differently are the same parties.
    const other = await upload(sheet('31-03-2026', 120_000).map((l) => l.replace('Velan Stores', 'M/s. Velan Stores Pvt Ltd')));
    expect(other.result.note).toMatch(/^Already set/);
    expect((await ledgers()).length).toBe(count);
  });
  it('a second sheet of the same day with other figures is held, with where Books\' figure came from', async () => {
    await booksFromSeptember();
    await upload(sheet('31-03-2026', 120_000), 'trial_balance', 'first sheet.csv');
    const { result } = await upload(sheet('31-03-2026', 130_000));
    expect(result.held).toBe(true);
    expect(result.note).toMatch(/set from first sheet\.csv/);
    expect(await openings()).toEqual(EXPECT(120_000));
  });
  it('debit and credit do not agree: held with the difference and a lead, no balancing entry', async () => {
    await booksFromSeptember();
    const { result } = await upload(sheet('31-03-2026', 120_000, 280_000)); // capital short by 1,40,000
    expect(result.held).toBe(true);
    expect(result.note).toMatch(/difference ₹1,40,000\.00\).*Velan Stores is exactly the difference/);
    expect(await openings()).toEqual({ [BANK]: '264850 dr' });
    expect((await ledgers()).some((l) => /suspense|difference/i.test(l.name) && Number(l.openingBalancePaise))).toBe(false);
  });
  it('a bank Books knows that the sheet does not list is asked; printed as nil it is nil, and stays so', async () => {
    await booksFromSeptember();
    const none = sheet('31-03-2026', 0).filter((l) => !l.startsWith(BANK));
    const asked = await upload(none);
    expect(asked.result.held).toBe(true);
    expect(asked.result.note).toMatch(/HDFC Bank XX4417 ₹2,64,850\.00 dr \(from its bank statement of 1 Sep 2026\).*0 if nothing/);
    expect(await openings()).toEqual({ [BANK]: '264850 dr' });
    const nil = await upload([...none, `${BANK},Bank Accounts,0,`]);
    expect(nil.result.held, nil.result.note).toBeUndefined();
    const want: Record<string, string> = EXPECT(0); delete want[BANK];
    expect(await openings()).toEqual(want);
    await sync();
    expect(await openings()).toEqual(want);
  });
  it('"HDFC Bank" with no number is the one HDFC account Books has; sheet first, its statement later: still one opening', async () => {
    await booksFromSeptember();
    const plain = sheet('31-03-2026', 120_000).map((l) => l.replace(BANK, 'HDFC Bank A/c'));
    expect((await upload(plain)).result.held).toBeUndefined();
    expect(await openings()).toEqual(EXPECT(120_000));

    ({ clientId } = await makeGroup(firmId, { clientName: `Lotus Tiles ${randomUUID().slice(0, 6)}` }));
    await upload(plain);
    await statement(264_850, '2026-09-01');
    await sync(); await sync();
    const o = await openings();
    expect(o['HDFC Bank A/c']).toBe('120000 dr');
    expect(o[BANK]).toBeUndefined();
  });
  it('a sheet with no date is asked for its date', async () => {
    await booksFromSeptember();
    const { result } = await upload(['Trial Balance', ...sheet('31-03-2026', 120_000).slice(1)]);
    expect(result.held).toBe(true);
    expect(result.note).toMatch(/tell us the date/);
  });
});

describe('balance sheet, and customers as one total', () => {
  it('a balance sheet printed side by side sets the same openings', async () => {
    await booksFromSeptember();
    const { result } = await upload([
      'Lotus Tiles', 'Balance Sheet as at 31-Mar-26', 'Liabilities,,Amount,Assets,,Amount',
      'Capital Account,,420000,Fixed Assets,,60000', 'Asha Capital,420000,,Furniture,60000,', 'Loans (Liability),,50000,Sundry Debtors,,140000', 'Term loan,50000,,Velan Stores,140000,',
      'Sundry Creditors,,40000,Stock in trade,,200000', `Meridian Boards,40000,,${BANK},,120000`, 'TDS Payable,,10000,,,', 'Total,,520000,Total,,520000',
    ], 'balance_sheet');
    expect(result.held, result.note).toBeUndefined();
    expect(await openings()).toEqual(EXPECT(120_000));
    expect((await audits('company.openings_set'))[0]!.meta).toMatchObject({ after: { kind: 'balance_sheet', asOf: '2026-03-31' } });
  });
  it('"Sundry Debtors" as one line, then the customers\' list: the list takes its place, in either order, never both', async () => {
    await booksFromSeptember();
    const lump = sheet('31-03-2026', 120_000).map((l) => l.replace('Velan Stores,Sundry Debtors', 'Sundry Debtors,'));
    await upload(lump);
    expect((await openings())['Sundry Debtors']).toBe('140000 dr');
    const list = (a: number) => ['Debtors opening as on 31-03-2026', 'Party Name,Amount', `Velan Stores,${a}`, 'Mani Traders,40000'];
    const wrong = await upload(list(90_000), 'debtors_outstanding');
    expect(wrong.result.held).toBe(true);
    expect(wrong.result.note).toMatch(/difference ₹10,000\.00/);
    await upload(list(100_000), 'debtors_outstanding');
    const o = await openings();
    expect([o['Sundry Debtors'], o['Velan Stores'], o['Mani Traders']]).toEqual([undefined, '100000 dr', '40000 dr']);
    await upload(lump); // the sheet once more
    expect(await openings()).toEqual(o);
  });
});
