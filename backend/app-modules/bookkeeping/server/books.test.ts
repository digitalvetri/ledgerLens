/**
 * Gate 4 (Books) — data loaders against the real Postgres (RLS on): Books home, Day/Bank/Cash Book numbers,
 * manual "Add entry" and the Day Book inline edit. Ends with a raw-SQL cross-check of the totals.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, auditLog, bankAccounts, bankLines, bankStatements, captures, closeAppDb, eq, sql, transactionEdits, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { addCashTransfer, insertEntry, loadCashSection, loadTallyReport, TransferError } from '@ledgerlens/server';
import { cashTransferKind } from '@ledgerlens/core/line-rules';
import { addManualEntry, loadBooksHome, loadClientBooks } from './books';
import { editTransaction, reviewTransaction } from '../../ledger/server/txn-actions';
import type { FirmContext } from '../../shared/server/context';
import { bankNote, bookEntriesOf, byAccount, byTime, entriesOf, firstNegative, ownMoney, parseAmountInput, runningBalance, totals } from '@ledgerlens/core/books-model';

const NOV = { from: '2026-11-01', to: '2026-11-30' };
const at = (d: string) => new Date(`${d}T12:00:00+05:30`);
let firmId: string;
let ownerId: string;
let A: Awaited<ReturnType<typeof makeGroup>>;
let B: Awaited<ReturnType<typeof makeGroup>>;
let hdfc: string;
let cash: string;
const ids = {} as Record<'shot' | 'text' | 'tea' | 'rejected' | 'oct' | 'sep' | 'manualCash' | 'manualIn', string>;

async function capture(kind: 'image' | 'text', textBody?: string) {
  return withFirm(firmId, async (tx) => {
    const [c] = await tx
      .insert(captures)
      .values({ firmId, clientId: A.clientId, clientGroupId: A.groupId, waMessageId: `BK${randomUUID().slice(0, 12)}`, senderName: 'Suresh', messageTs: at('2026-11-01'), status: 'extracted', kind, textBody: textBody ?? null })
      .returning({ id: captures.id });
    return c!.id;
  });
}

async function entry(v: { source: 'screenshot' | 'text' | 'bill'; amount: number; dir: 'inflow' | 'outflow'; date: string; accountId?: string | null; payMode?: 'cash' | 'unknown'; reviewState?: 'approved' | 'rejected'; reconState?: 'matched' | 'unmatched' | 'unreconciled'; party?: string; extraBill?: boolean }) {
  const capId = await capture(v.source === 'text' ? 'text' : 'image', v.source === 'text' ? `paid ${v.amount / 100}` : undefined);
  return withFirm(firmId, async (tx) => {
    const id = await insertEntry(
      tx,
      {
        firmId,
        clientId: A.clientId,
        clientGroupId: A.groupId,
        captureId: capId,
        source: v.source,
        amountPaise: v.amount,
        txnAt: at(v.date),
        direction: v.dir,
        reviewState: v.reviewState ?? 'approved',
        reconState: v.reconState ?? 'unreconciled',
        accountId: v.accountId ?? null,
        payMode: v.payMode ?? 'unknown',
        partyName: v.party ?? null,
      },
      { captureId: capId, kind: v.source },
    );
    if (v.extraBill) {
      const bill = await tx.insert(captures).values({ firmId, clientId: A.clientId, clientGroupId: A.groupId, waMessageId: `BK${randomUUID().slice(0, 12)}`, messageTs: at(v.date), status: 'extracted' }).returning({ id: captures.id });
      await tx.execute(sql`insert into entry_proofs (firm_id, transaction_id, capture_id, kind, is_primary) values (${firmId}, ${id}, ${bill[0]!.id}, 'bill', false)`);
    }
    return id;
  });
}

const ctx = () =>
  ({
    firmId,
    user: { id: ownerId, name: 'Owner', email: 'o@test.local' },
    role: 'owner',
    firm: { settings: { max_amount_paise: 10_000_000_000 } },
    db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(firmId, fn, { userId: ownerId }),
    can: () => true,
  }) as unknown as FirmContext;

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
  A = await makeGroup(firmId, { clientName: 'Anand Hardware', name: 'Anand – Accounts' });
  B = await makeGroup(firmId, { clientName: 'Bala Stores', name: 'Bala – Accounts', connectionId: A.connectionId });
  await withFirm(firmId, async (tx) => {
    const [h] = await tx.insert(bankAccounts).values({ firmId, clientId: A.clientId, kind: 'bank', bankName: 'HDFC', accountMasked: 'XXXX1234', last4: '1234', openingBalancePaise: 10_000_000, openingDate: '2026-10-01' }).returning();
    // Every client gets its Cash account automatically; give it an opening balance.
    const [c] = await tx.update(bankAccounts).set({ openingBalancePaise: 500_000 }).where(and(eq(bankAccounts.clientId, A.clientId), eq(bankAccounts.kind, 'cash'))).returning();
    hdfc = h!.id;
    cash = c!.id;
  });

  // Book entries (paise). November is the period under test.
  ids.shot = await entry({ source: 'screenshot', amount: 250_000, dir: 'outflow', date: '2026-11-05', accountId: hdfc, reconState: 'matched', party: 'Kovai Traders', extraBill: true });
  ids.text = await entry({ source: 'text', amount: 2_500_000, dir: 'inflow', date: '2026-11-10', accountId: hdfc, reconState: 'unmatched', party: 'Ravi' });
  ids.tea = await entry({ source: 'text', amount: 4_000, dir: 'outflow', date: '2026-11-12', payMode: 'cash' });
  ids.rejected = await entry({ source: 'screenshot', amount: 9_999_900, dir: 'outflow', date: '2026-11-06', accountId: hdfc, reviewState: 'rejected' });
  ids.oct = await entry({ source: 'screenshot', amount: 1_000_000, dir: 'outflow', date: '2026-10-20', accountId: hdfc });
  ids.sep = await entry({ source: 'screenshot', amount: 777_700, dir: 'outflow', date: '2026-09-15', accountId: hdfc }); // before the opening date
  ids.manualCash = (await withFirm(firmId, (tx) => addManualEntry(tx, firmId, ownerId, { clientId: A.clientId, date: '2026-11-15', amountPaise: 100_000, direction: 'out', partyName: 'Driver', accountId: cash, note: 'diesel' }))).id;
  ids.manualIn = (await withFirm(firmId, (tx) => addManualEntry(tx, firmId, ownerId, { clientId: A.clientId, date: '2026-11-20', amountPaise: 50_000, direction: 'in', partyName: 'Walk-in', accountId: null, note: null }))).id;

  // HDFC statement for 1–8 Nov: one line matched to the screenshot, one ignored, two with no proof.
  await withFirm(firmId, async (tx) => {
    const [s] = await tx
      .insert(bankStatements)
      .values({ firmId, clientId: A.clientId, bankName: 'HDFC', accountMasked: 'XXXX1234', bankAccountId: hdfc, periodStart: at('2026-11-01'), periodEnd: at('2026-11-08'), fileKey: 'test/hdfc.csv', parseStatus: 'parsed', openingBalancePaise: 9_000_000, closingBalancePaise: 9_033_000 })
      .returning();
    const line = (d: string, debit: number, credit: number, bal: number, extra: Partial<typeof bankLines.$inferInsert> = {}) => ({ firmId, statementId: s!.id, bankAccountId: hdfc, postedAt: at(d), narration: `line ${d}`, debitPaise: debit, creditPaise: credit, balancePaise: bal, lineHash: randomUUID(), ...extra });
    const [l1] = await tx.insert(bankLines).values(line('2026-11-05', 250_000, 0, 8_750_000, { matchState: 'matched', transactionId: ids.shot })).returning();
    await tx.insert(bankLines).values([line('2026-11-06', 0, 300_000, 9_050_000), line('2026-11-07', 12_000, 0, 9_038_000, { matchState: 'ignored', ignoreReason: 'bank charges' }), line('2026-11-08', 5_000, 0, 9_033_000)]);
    await tx.update(transactions).set({ bankLineId: l1!.id }).where(eq(transactions.id, ids.shot));
  });
});
afterAll(() => closeAppDb());

describe('Books home', () => {
  it('one row per client with entries, money in and money out for the period (rejected left out)', async () => {
    const rows = await withFirm(firmId, (tx) => loadBooksHome(tx, firmId, NOV));
    const a = rows.find((r) => r.id === A.clientId)!;
    expect(a).toMatchObject({ name: 'Anand Hardware', entries: 5, inPaise: 2_550_000, outPaise: 354_000 });
    expect(a.lastActivity).not.toBeNull();
    expect(rows.find((r) => r.id === B.clientId)).toMatchObject({ entries: 0, inPaise: 0, outPaise: 0, missingProof: 0, coverage: null, lastActivity: null });
  });

  it('missing proof and coverage agree with the tally report (ignored lines left out)', async () => {
    const rows = await withFirm(firmId, (tx) => loadBooksHome(tx, firmId, NOV));
    const a = rows.find((r) => r.id === A.clientId)!;
    expect(a).toMatchObject({ lines: 3, matchedLines: 1, missingProof: 2 });
    expect(a.coverage).toBeCloseTo(1 / 3, 6);
    const { report } = await withFirm(firmId, (tx) => loadTallyReport(tx, firmId, { clientId: A.clientId, ...NOV }));
    expect(report.buckets.missingProof.length).toBe(a.missingProof);
    expect(report.coverage.byCount).toBeCloseTo(a.coverage!, 6);
  });

  it('a period with no entries shows zeros and no coverage', async () => {
    const rows = await withFirm(firmId, (tx) => loadBooksHome(tx, firmId, { from: '2025-01-01', to: '2025-01-31' }));
    expect(rows.find((r) => r.id === A.clientId)).toMatchObject({ entries: 0, inPaise: 0, outPaise: 0, coverage: null });
  });
});

describe('Client books', () => {
  it('Day Book: live entries in date order with proofs (screenshot + bill, message, none for manual) and tally chips', async () => {
    const b = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, A.clientId, NOV)))!;
    expect(b.entries.map((e) => e.id)).toEqual([ids.shot, ids.text, ids.tea, ids.manualCash, ids.manualIn]);
    const by = Object.fromEntries(b.entries.map((e) => [e.id, e]));
    expect(by[ids.shot]).toMatchObject({ proofs: ['screenshot', 'bill'], tally: 'matched', direction: 'out', partyName: 'Kovai Traders' });
    expect(by[ids.text]).toMatchObject({ proofs: ['text'], tally: 'missing', direction: 'in' });
    expect(by[ids.tea]).toMatchObject({ proofs: ['text'], tally: 'cash', accountId: null, bookAccountId: cash, isCash: true });
    expect(by[ids.manualCash]).toMatchObject({ proofs: [], source: 'manual', tally: 'cash', accountId: cash, narration: 'diesel' });
    expect(by[ids.manualIn]).toMatchObject({ tally: 'unchecked', accountId: null, bookAccountId: null });
    expect(b.groups).toEqual([{ id: A.groupId, name: 'Anand – Accounts' }]);
  });

  it('Bank Book: opening from the account, brought forward through October, running balance to the period end', async () => {
    const b = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, A.clientId, NOV)))!;
    const h = b.accounts.find((a) => a.id === hdfc)!;
    expect(h).toMatchObject({ kind: 'bank', label: 'HDFC XX1234', openingPaise: 10_000_000, openingSource: 'account', statements: 1 });
    expect(h.broughtForwardPaise).toBe(9_000_000); // the September entry is before the opening date
    const run = runningBalance(h.broughtForwardPaise, entriesOf(b.entries, [hdfc]));
    expect(run.rows.map((r) => r.balancePaise)).toEqual([8_750_000, 11_250_000]);
    expect(run.closingPaise).toBe(11_250_000);
  });

  it('Bank Book note: bank statement balance on or before the period end and the difference in plain words', async () => {
    const b = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, A.clientId, NOV)))!;
    const h = b.accounts.find((a) => a.id === hdfc)!;
    expect(h.bankClosing?.paise).toBe(9_033_000);
    expect(h.bankClosing?.at.slice(0, 10)).toBe('2026-11-08');
    expect(bankNote(11_250_000, h.bankClosing)).toEqual({ kind: 'book_higher', diffPaise: 2_217_000 });
    // Before any statement line: no bank balance yet.
    const oct = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, A.clientId, { from: '2026-10-01', to: '2026-10-31' })))!;
    expect(oct.accounts.find((a) => a.id === hdfc)!.bankClosing).toBeNull();
  });

  it('Cash Book: cash-mode entries without an account and entries paid via Cash, with the cash opening balance', async () => {
    const b = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, A.clientId, NOV)))!;
    const c = b.accounts.find((a) => a.kind === 'cash')!;
    expect(c.broughtForwardPaise).toBe(500_000);
    const run = runningBalance(c.broughtForwardPaise, entriesOf(b.entries, [cash]));
    expect(run.rows.map((r) => r.entry.id)).toEqual([ids.tea, ids.manualCash]);
    expect(run.closingPaise).toBe(396_000);
    // December carries November's cash forward.
    const dec = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, A.clientId, { from: '2026-12-01', to: '2026-12-31' })))!;
    expect(dec.accounts.find((a) => a.kind === 'cash')!.broughtForwardPaise).toBe(396_000);
    expect(dec.accounts.find((a) => a.id === hdfc)!.broughtForwardPaise).toBe(11_250_000);
  });

  it('Summary: totals, by account (Not known yet kept apart) and by week', async () => {
    const b = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, A.clientId, NOV)))!;
    expect(totals(b.entries)).toEqual({ inPaise: 2_550_000, outPaise: 354_000, netPaise: 2_196_000 });
    const acc = byAccount(b.entries, b.accounts);
    expect(acc.find((r) => r.key === hdfc)).toMatchObject({ inPaise: 2_500_000, outPaise: 250_000, count: 2 });
    expect(acc.find((r) => r.key === cash)).toMatchObject({ inPaise: 0, outPaise: 104_000, count: 2 });
    expect(acc.find((r) => r.key === 'none')).toMatchObject({ label: 'Not known yet', inPaise: 50_000 });
    const wk = byTime(b.entries, NOV.from, NOV.to);
    expect(wk.unit).toBe('week');
    expect(wk.rows[0]!.key).toBe('2026-10-26'); // Monday of the week holding 1 Nov
    expect(wk.rows.reduce((s, r) => s + r.inPaise, 0)).toBe(2_550_000);
    expect(byTime(b.entries, '2026-04-01', '2027-03-31').rows).toHaveLength(12);
  });

  it('an unknown client is null (page shows 404)', async () => {
    expect(await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, randomUUID(), NOV))).toBeNull();
  });
});

describe('Add entry and inline edit', () => {
  it('Add entry writes a manual, approved entry with no proof, audited as entry.manual_add', async () => {
    const [t] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, ids.manualCash)));
    expect(t).toMatchObject({ source: 'manual', reviewState: 'approved', captureId: null, amountPaise: 100_000, direction: 'outflow', accountId: cash, accountSource: 'manual', payMode: 'cash', clientGroupId: A.groupId });
    const logs = await withFirm(firmId, (tx) => tx.select().from(auditLog).where(and(eq(auditLog.entityId, ids.manualCash), eq(auditLog.action, 'entry.manual_add'))));
    expect(logs).toHaveLength(1);
  });

  it('Add entry refuses another client’s account and a zero amount', async () => {
    const other = await withFirm(firmId, async (tx) => (await tx.insert(bankAccounts).values({ firmId, clientId: B.clientId, kind: 'bank', bankName: 'SBI', last4: '9999' }).returning())[0]!.id);
    await expect(withFirm(firmId, (tx) => addManualEntry(tx, firmId, ownerId, { clientId: A.clientId, date: '2026-11-21', amountPaise: 100, direction: 'out', accountId: other }))).rejects.toThrow(/does not belong/);
    await expect(withFirm(firmId, (tx) => addManualEntry(tx, firmId, ownerId, { clientId: A.clientId, date: '2026-11-21', amountPaise: 0, direction: 'out' }))).rejects.toThrow();
    expect(parseAmountInput('₹1,23,456.50')).toBe(12_345_650);
    expect(parseAmountInput('0')).toBeNull();
    expect(parseAmountInput('12.345')).toBeNull();
  });

  it('inline edit of party, narration and paid via is recorded in transaction_edits and sets Paid via as manual', async () => {
    const out = await editTransaction(ctx(), ids.manualIn, { partyName: 'Walk-in customer', narration: 'counter sale', accountId: hdfc });
    expect(out.changed.sort()).toEqual(['accountId', 'narration', 'partyName']);
    const [t] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, ids.manualIn)));
    expect(t).toMatchObject({ partyName: 'Walk-in customer', narration: 'counter sale', accountId: hdfc, accountSource: 'manual' });
    const edits = await withFirm(firmId, (tx) => tx.select().from(transactionEdits).where(eq(transactionEdits.transactionId, ids.manualIn)));
    expect(edits.map((e) => e.field).filter((f) => f !== 'created').sort()).toEqual(['accountId', 'narration', 'partyName']);
    // The entry now sits in the HDFC book.
    const b = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, A.clientId, NOV)))!;
    expect(entriesOf(b.entries, [hdfc]).map((e) => e.id)).toContain(ids.manualIn);
    await expect(editTransaction(ctx(), ids.manualIn, { accountId: randomUUID() })).rejects.toThrow(/does not belong/);
    // put it back for the cross-check below
    await editTransaction(ctx(), ids.manualIn, { accountId: null });
  });

  it('SQL cross-check: raw sums equal the loader totals', async () => {
    const [raw] = (await withFirm(firmId, (tx) =>
      tx.execute(sql`
        select count(*)::int as n,
          coalesce(sum(amount_paise) filter (where direction = 'inflow'), 0)::bigint as money_in,
          coalesce(sum(amount_paise) filter (where direction <> 'inflow'), 0)::bigint as money_out
        from transactions
        where firm_id = ${firmId} and client_id = ${A.clientId} and amount_paise is not null
          and review_state not in ('rejected', 'duplicate')
          and txn_at >= '2026-11-01T00:00:00+05:30' and txn_at < '2026-12-01T00:00:00+05:30'`),
    )) as unknown as { n: number; money_in: string; money_out: string }[];
    const [bank] = (await withFirm(firmId, (tx) =>
      tx.execute(sql`
        select count(*) filter (where match_state <> 'ignored')::int as lines,
          count(*) filter (where match_state = 'unmatched')::int as missing
        from bank_lines where firm_id = ${firmId} and bank_account_id = ${hdfc}
          and posted_at >= '2026-11-01T00:00:00+05:30' and posted_at < '2026-12-01T00:00:00+05:30'`),
    )) as unknown as { lines: number; missing: number }[];
    const home = (await withFirm(firmId, (tx) => loadBooksHome(tx, firmId, NOV))).find((r) => r.id === A.clientId)!;
    const books = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, A.clientId, NOV)))!;
    console.log(
      `[books SQL cross-check] Nov 2026, ${home.name}: SQL entries=${raw!.n} in=${raw!.money_in} out=${raw!.money_out} | ` +
        `home entries=${home.entries} in=${home.inPaise} out=${home.outPaise} | day book in=${totals(books.entries).inPaise} out=${totals(books.entries).outPaise} | ` +
        `SQL bank lines=${bank!.lines} missing=${bank!.missing} | home missing proof=${home.missingProof} coverage=${home.coverage?.toFixed(4)}`,
    );
    expect(home.entries).toBe(raw!.n);
    expect(home.inPaise).toBe(Number(raw!.money_in));
    expect(home.outPaise).toBe(Number(raw!.money_out));
    expect(totals(books.entries)).toMatchObject({ inPaise: Number(raw!.money_in), outPaise: Number(raw!.money_out) });
    expect(home.missingProof).toBe(bank!.missing);
    expect(home.lines).toBe(bank!.lines);
  });
});

describe('Cash Book gaps (client B)', () => {
  const DEC = { from: '2026-12-01', to: '2026-12-31' };
  let bHdfc: string;
  let bCash: string;
  let atmLine: string;
  const cashOf = (b: NonNullable<Awaited<ReturnType<typeof loadClientBooks>>>) => {
    const acct = b.accounts.filter((a) => a.kind === 'cash');
    const mine = bookEntriesOf(b.entries, acct);
    return runningBalance(acct.reduce((s, a) => s + a.broughtForwardPaise, 0), mine);
  };

  beforeAll(async () => {
    await withFirm(firmId, async (tx) => {
      const [h] = await tx.insert(bankAccounts).values({ firmId, clientId: B.clientId, kind: 'bank', bankName: 'SBI', accountMasked: 'XXXX9876', last4: '9876' }).returning();
      const [c] = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.clientId, B.clientId), eq(bankAccounts.kind, 'cash')));
      bHdfc = h!.id;
      bCash = c!.id;
      const [s] = await tx
        .insert(bankStatements)
        .values({ firmId, clientId: B.clientId, bankName: 'SBI', accountMasked: 'XXXX9876', bankAccountId: bHdfc, periodStart: at('2026-12-01'), periodEnd: at('2026-12-10'), fileKey: 'test/sbi.csv', parseStatus: 'parsed' })
        .returning();
      const [l] = await tx
        .insert(bankLines)
        .values({ firmId, statementId: s!.id, bankAccountId: bHdfc, postedAt: at('2026-12-03'), narration: 'ATM WDL/SBI ATM GANDHIPURAM', debitPaise: 1_000_000, creditPaise: 0, balancePaise: 5_000_000, lineHash: randomUUID() })
        .returning();
      atmLine = l!.id;
    });
  });

  it('cashTransferKind spots ATM / self-cheque withdrawals and cash deposits, never charges', () => {
    expect(cashTransferKind({ narration: 'ATM WDL/SBI ATM GANDHIPURAM', debitPaise: 1, creditPaise: 0 })).toBe('withdrawal');
    expect(cashTransferKind({ narration: 'CASH WITHDRAWAL SELF CHQ 000123', debitPaise: 1, creditPaise: 0 })).toBe('withdrawal');
    expect(cashTransferKind({ narration: 'BY CASH DEPOSIT - BRANCH', debitPaise: 0, creditPaise: 1 })).toBe('deposit');
    expect(cashTransferKind({ narration: 'ATM CHG FOR 3 TXNS', debitPaise: 1, creditPaise: 0 })).toBeNull();
    expect(cashTransferKind({ narration: 'UPI/KOVAI TRADERS/PAYMENT', debitPaise: 1, creditPaise: 0 })).toBeNull();
    // Direction must agree with the line.
    expect(cashTransferKind({ narration: 'ATM WDL REVERSAL', debitPaise: 0, creditPaise: 1 })).toBeNull();
  });

  it('a client with no cash at all gets no Cash section in the report', async () => {
    expect(await withFirm(firmId, (tx) => loadCashSection(tx, firmId, { clientId: B.clientId, ...DEC }))).toBeNull();
  });

  it('cash withdrawn from a missing-proof bank line: bank out matched to the line + cash in, not money in / out', async () => {
    const t = await withFirm(firmId, (tx) => addCashTransfer(tx, { firmId, userId: ownerId, clientId: B.clientId, kind: 'withdrawal', bankLineId: atmLine }));
    const rows = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.transferId, t.transferId)));
    const bankSide = rows.find((r) => r.id === t.bankEntryId)!;
    const cashSide = rows.find((r) => r.id === t.cashEntryId)!;
    expect(bankSide).toMatchObject({ accountId: bHdfc, direction: 'outflow', amountPaise: 1_000_000, reconState: 'manually_matched', bankLineId: atmLine, payMode: 'unknown' });
    expect(cashSide).toMatchObject({ accountId: bCash, direction: 'inflow', amountPaise: 1_000_000, payMode: 'cash' });
    const [line] = await withFirm(firmId, (tx) => tx.select().from(bankLines).where(eq(bankLines.id, atmLine)));
    expect(line).toMatchObject({ matchState: 'matched', transactionId: t.bankEntryId });

    const b = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, B.clientId, DEC)))!;
    expect(cashOf(b).closingPaise).toBe(1_000_000);
    expect(b.entries.every((e) => e.transferId === t.transferId)).toBe(true);
    expect(totals(ownMoney(b.entries))).toEqual({ inPaise: 0, outPaise: 0, netPaise: 0 });
    // Books home: a transfer is not the client's money in / out, and the ATM line no longer lacks proof.
    const home = (await withFirm(firmId, (tx) => loadBooksHome(tx, firmId, DEC))).find((r) => r.id === B.clientId)!;
    expect(home).toMatchObject({ entries: 0, inPaise: 0, outPaise: 0, lines: 1, matchedLines: 1, missingProof: 0 });
    // Report: the Cash section shows it as cash withdrawn.
    const cashSec = (await withFirm(firmId, (tx) => loadCashSection(tx, firmId, { clientId: B.clientId, ...DEC })))!;
    expect(cashSec).toMatchObject({ openingPaise: 0, inPaise: 1_000_000, closingPaise: 1_000_000 });
    expect(cashSec.entries[0]).toMatchObject({ transfer: true, direction: 'in', partyName: 'SBI XX9876' });
    // A line can only be used once.
    await expect(withFirm(firmId, (tx) => addCashTransfer(tx, { firmId, userId: ownerId, clientId: B.clientId, kind: 'withdrawal', bankLineId: atmLine }))).rejects.toThrow(TransferError);
  });

  it('rejecting one side of a transfer rejects the other and frees the bank line; reopening brings both back', async () => {
    const t = await withFirm(firmId, (tx) => addCashTransfer(tx, { firmId, userId: ownerId, clientId: B.clientId, kind: 'deposit', bankAccountId: bHdfc, amountPaise: 200_000, txnAt: at('2026-12-05') }));
    await reviewTransaction(ctx(), t.cashEntryId, { action: 'reject' });
    const states = async () => Object.fromEntries((await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.transferId, t.transferId)))).map((r) => [r.id, r.reviewState]));
    expect(await states()).toEqual({ [t.bankEntryId]: 'rejected', [t.cashEntryId]: 'rejected' });
    await reviewTransaction(ctx(), t.bankEntryId, { action: 'approve' });
    expect(await states()).toEqual({ [t.bankEntryId]: 'approved', [t.cashEntryId]: 'approved' });
    // A transfer side cannot move between bank and cash.
    await expect(editTransaction(ctx(), t.cashEntryId, { accountId: bHdfc })).rejects.toThrow(/one side of a cash withdrawal or deposit/);
    await reviewTransaction(ctx(), t.bankEntryId, { action: 'reject' });
  });

  it('Paid via changed from Cash to a bank: the cash mark follows, so it is checked against the bank', async () => {
    const id = (await withFirm(firmId, (tx) => addManualEntry(tx, firmId, ownerId, { clientId: B.clientId, date: '2026-12-08', amountPaise: 30_000, direction: 'out', partyName: 'Tea shop', accountId: bCash, note: null }))).id;
    const pm = async () => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, id))))[0]!.payMode;
    expect(await pm()).toBe('cash');
    await editTransaction(ctx(), id, { accountId: bHdfc });
    expect(await pm()).toBe('unknown');
    let b = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, B.clientId, DEC)))!;
    expect(b.entries.find((e) => e.id === id)).toMatchObject({ isCash: false, bookAccountId: bHdfc, tally: 'unchecked' });
    // Back to Cash, then to "Not known yet": it leaves the Cash Book.
    await editTransaction(ctx(), id, { accountId: bCash });
    expect(await pm()).toBe('cash');
    await editTransaction(ctx(), id, { accountId: null });
    expect(await pm()).toBe('unknown');
    b = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, B.clientId, DEC)))!;
    expect(b.entries.find((e) => e.id === id)).toMatchObject({ isCash: false, bookAccountId: null });
    await reviewTransaction(ctx(), id, { action: 'reject' });
  });

  it('opening cash dated inside the period: earlier cash entries are already in it, the rest run from it', async () => {
    const early = (await withFirm(firmId, (tx) => addManualEntry(tx, firmId, ownerId, { clientId: B.clientId, date: '2026-12-02', amountPaise: 70_000, direction: 'out', partyName: 'Before count', accountId: bCash, note: null }))).id;
    const late = (await withFirm(firmId, (tx) => addManualEntry(tx, firmId, ownerId, { clientId: B.clientId, date: '2026-12-12', amountPaise: 40_000, direction: 'out', partyName: 'After count', accountId: bCash, note: null }))).id;
    await withFirm(firmId, (tx) => tx.update(bankAccounts).set({ openingBalancePaise: 2_500_000, openingDate: '2026-12-10' }).where(eq(bankAccounts.id, bCash)));
    const b = (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, B.clientId, DEC)))!;
    const acct = b.accounts.find((a) => a.id === bCash)!;
    expect(acct).toMatchObject({ openingSince: '2026-12-10', broughtForwardPaise: 2_500_000 });
    const run = cashOf(b);
    // The ATM withdrawal (3 Dec) and the early spend (2 Dec) are before the count: only the late spend runs.
    expect(run.rows.map((r) => r.entry.id)).toEqual([late]);
    expect(run.closingPaise).toBe(2_460_000);
    const sec = (await withFirm(firmId, (tx) => loadCashSection(tx, firmId, { clientId: B.clientId, ...DEC })))!;
    expect(sec).toMatchObject({ openingPaise: 2_500_000, openingOn: '2026-12-10', outPaise: 40_000, closingPaise: 2_460_000 });
    expect(sec.entries.map((e) => e.id)).toEqual([late]);
    void early;
  });

  it('cash spent beyond cash in hand is flagged with the first day it went below zero', () => {
    const rows = runningBalance(10_000, [
      { id: 'a', txnAt: '2026-12-01T06:30:00.000Z', direction: 'out' as const, amountPaise: 4_000 },
      { id: 'b', txnAt: '2026-12-04T06:30:00.000Z', direction: 'out' as const, amountPaise: 9_000 },
      { id: 'c', txnAt: '2026-12-05T06:30:00.000Z', direction: 'in' as const, amountPaise: 5_000 },
    ]).rows;
    expect(firstNegative(rows, 10_000)).toEqual({ on: '2026-12-04', lowestPaise: -3_000 });
    expect(firstNegative([], -1)).toEqual({ on: 'opening', lowestPaise: -1 });
  });
});

describe('Ledger shows approved entries only', () => {
  it('waiting in Review stays off the Ledger (list, day ledger, brought forward) and appears once approved', async () => {
    const C = await makeGroup(firmId, { clientName: 'Chitra Ledger Co', name: 'Chitra – Accounts', connectionId: A.connectionId });
    const add = (amount: number, date: string, reviewState: 'approved' | 'auto_approved' | 'needs_review') =>
      withFirm(firmId, (tx) =>
        insertEntry(tx, { firmId, clientId: C.clientId, clientGroupId: C.groupId, captureId: null, source: 'manual', amountPaise: amount, txnAt: at(date), direction: 'inflow', reviewState, reconState: 'unreconciled', payMode: 'unknown' }, null),
      );
    await add(10_000, '2026-11-05', 'approved');
    await add(20_000, '2026-11-06', 'auto_approved');
    const waiting = await add(40_000, '2026-11-07', 'needs_review');

    const home = async (ledger: boolean) => (await withFirm(firmId, (tx) => loadBooksHome(tx, firmId, NOV, { ledger }))).find((r) => r.id === C.clientId)!;
    const days = async (ledger: boolean) => (await withFirm(firmId, (tx) => loadClientBooks(tx, firmId, C.clientId, NOV, { ledger })))!.entries.map((e) => e.amountPaise);

    expect(await home(true)).toMatchObject({ entries: 2, inPaise: 30_000 });
    expect(await days(true)).toEqual([10_000, 20_000]);
    // Bookkeeping (no `ledger`) is unchanged: it still lists the entry waiting in Review.
    expect(await home(false)).toMatchObject({ entries: 3, inPaise: 70_000 });
    expect(await days(false)).toEqual([10_000, 20_000, 40_000]);

    // Approved in Review → on the Ledger. Sent back to Review (e.g. from Data entry) → off it again.
    const setState = (s: 'approved' | 'needs_review') => withFirm(firmId, (tx) => tx.update(transactions).set({ reviewState: s }).where(eq(transactions.id, waiting)));
    await setState('approved');
    expect(await days(true)).toEqual([10_000, 20_000, 40_000]);
    await setState('needs_review');
    expect(await days(true)).toEqual([10_000, 20_000]);
  });
});
