/**
 * What the books themselves show to be missing or counted twice. Read only: each is reported with the figures for a
 * person to settle. No opening capital, adjustment or balancing entry is ever made from here.
 */
import { and, bankAccounts, bankStatements, clients, deCapturePostings, deCompanies, deVouchers, desc, eq, isNotNull, sql, transactions } from '@ledgerlens/db';
import { REMARKS_CHANGED, bankOpenings } from './autoBooks';
import { olderWaitingCtx, yearEndChecksCtx, yearsCtx } from './booksStart';
import { ledgerBalances, openingDifference } from './engine/balances';
import { foldGoods, goodsDays } from './engine/goodsOnHand';
import { alive, currentCtx, prisma, rawTx } from './lib/prisma';

export interface BooksWarning { key: string; label: string; severity: 'critical' | 'high' | 'medium'; count: number; detail: string }

const inr = (p: number) => `₹${(Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const DAY = 86_400_000;

/** Assets brought in with nothing against them: the capital (or a liability) the client began with was never given. */
async function openings(companyId: string): Promise<BooksWarning> {
  const gap = await openingDifference(companyId);
  return {
    key: 'openings_missing', label: 'Opening balances are incomplete', severity: 'critical', count: gap ? 1 : 0,
    detail: !gap ? 'Opening debits equal opening credits.'
      : `Opening ${gap > 0 ? 'assets' : 'liabilities'} are ${inr(gap)} more than opening ${gap > 0 ? 'capital and liabilities' : 'assets'}. Ask the client for the opening capital and every balance they began with, and enter them. No amount is assumed.`,
  };
}

/**
 * Tax paid beyond what Books owes. For GST the month may not be set off yet, so what is owed is output tax less the
 * credit that can be used, not only what GST Payable shows.
 */
export async function taxOverpaid(companyId: string, to?: string | null): Promise<{ ledger: string; paise: number }[]> {
  const rows = (await ledgerBalances(companyId, to ? { to } : {})).filter((r) => r.primaryGroupName === 'Duties & Taxes' || r.primaryGroupName === 'Current Liabilities');
  const is = (n: string, re: RegExp) => re.test(n.toLowerCase());
  const gst = (n: string) => is(n, /\b(gst|cgst|sgst|igst|utgst|cess)\b/);
  const rcm = (n: string) => is(n, /\b(reverse charge|rcm)\b/);
  const out: { ledger: string; paise: number }[] = [];
  const toSetOff = -rows.filter((r) => gst(r.ledgerName) && is(r.ledgerName, /\b(output|input)\b/) && !rcm(r.ledgerName) && !is(r.ledgerName, /\bhold\b/)).reduce((n, r) => n + r.closingPaise, 0);
  for (const r of rows) {
    if (r.closingPaise <= 0 || !is(r.ledgerName, /\bpayable\b/)) continue;
    const tax = gst(r.ledgerName) || is(r.ledgerName, /\b(tds|tcs|tax|pf|epf|provident fund|esi|esic|duty)\b/);
    if (!tax) continue;
    const over = gst(r.ledgerName) && !rcm(r.ledgerName) ? r.closingPaise - Math.max(toSetOff, 0) : r.closingPaise;
    if (over > 0) out.push({ ledger: r.ledgerName, paise: over });
  }
  return out;
}

/** Capital received on the day a bank's opening balance starts, for the same amount: perhaps the same money twice. */
async function capitalTwice(companyId: string): Promise<BooksWarning> {
  const { firmId } = currentCtx(), tx = rawTx();
  const [co] = await tx.select({ clientId: deCompanies.clientId }).from(deCompanies).where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.id, companyId)));
  const opens = co?.clientId ? (await bankOpenings(tx, firmId, co.clientId)).filter((o) => o.opening) : [];
  const hits: string[] = [];
  if (opens.length) {
    const lines = await prisma.bookkeepingVoucherEntry.findMany({
      where: { tallyCompanyId: companyId, entryType: 'cr', ledger: { group: { name: 'Capital Account' } }, voucher: { status: 'active', ...alive } },
      select: { amountPaise: true, voucher: { select: { id: true, voucherNumber: true, date: true, entries: { select: { entryType: true, bankStatementLineId: true, ledger: { select: { name: true } } } } } } },
    });
    for (const l of lines) {
      const v = l.voucher, bank = v.entries.find((e) => e.entryType === 'dr');
      if (!bank || bank.bankStatementLineId) continue; // seen on the statement: it did come in
      const o = opens.find((x) => x.opening === Number(l.amountPaise) && (x.last4 ? bank.ledger.name.includes(x.last4) : bank.ledger.name === x.name) && (!x.date || Math.abs(Date.parse(x.date) - Date.parse(v.date)) <= 7 * DAY));
      if (!o) continue;
      const [asked] = await tx.select({ flags: transactions.validationFlags }).from(deCapturePostings).innerJoin(transactions, eq(transactions.id, deCapturePostings.transactionId)).where(and(eq(deCapturePostings.tallyCompanyId, companyId), eq(deCapturePostings.voucherId, v.id)));
      if (asked?.flags?.includes('OPENING_OR_CAPITAL')) continue; // a person said it is separate money
      hits.push(`${v.voucherNumber} ${v.date}: capital ${inr(Number(l.amountPaise))} is also the opening balance of ${bank.ledger.name}`);
    }
  }
  return { key: 'capital_or_opening', label: 'Capital that may be the opening bank balance again', severity: 'high', count: hits.length, detail: hits.slice(0, 5).join('; ') || 'None.' };
}

/** Goods sold whose cost nobody gave: taken as used up to the value of the sales, until the real cost is told. */
async function stockNotCounted(companyId: string, to?: string | null): Promise<BooksWarning> {
  const [now] = foldGoods(await goodsDays(companyId), [to ?? '9999-12-31']);
  return {
    key: 'stock_not_counted', label: 'Cost of the goods sold is not known', severity: 'medium', count: now!.assumed > 0 ? 1 : 0,
    detail: now!.assumed > 0 ? `Sales do not say what their goods cost, so ${inr(now!.assumed)} of the goods bought is taken as sold and ${inr(now!.held)} as still in stock. Count the stock, or give the cost ("cost of goods sold 5000"), for the exact profit.` : 'None.',
  };
}

async function remarksChanged(companyId: string): Promise<BooksWarning> {
  const rows = (await rawTx().select({ error: deCapturePostings.error, number: deVouchers.voucherNumber }).from(deCapturePostings).innerJoin(deVouchers, eq(deVouchers.id, deCapturePostings.voucherId))
    .where(and(eq(deCapturePostings.tallyCompanyId, companyId), eq(deCapturePostings.status, 'posted'), isNotNull(deCapturePostings.error)))).filter((r) => r.error!.startsWith(REMARKS_CHANGED));
  return { key: 'remarks_changed', label: 'Remarks changed after posting', severity: 'medium', count: rows.length, detail: rows.slice(0, 5).map((r) => `${r.number}: ${r.error}`).join(' ') || 'None.' };
}

/** The day each cash ledger first goes below zero, and what is missing for that to be possible. Nothing is added to fix it. */
async function cashBelowZero(companyId: string, to?: string | null): Promise<BooksWarning> {
  const cash = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive, group: { name: 'Cash-in-Hand' } }, select: { id: true, name: true, openingBalancePaise: true, openingBalanceType: true } });
  const said: string[] = [];
  for (const l of cash) {
    const opening = Number(l.openingBalancePaise ?? 0) * (l.openingBalanceType === 'cr' ? -1 : 1);
    const lines = await prisma.bookkeepingVoucherEntry.findMany({
      where: { tallyCompanyId: companyId, ledgerId: l.id, voucher: { status: 'active', ...alive, ...(to ? { date: { lte: to } } : {}) } },
      select: { entryType: true, amountPaise: true, voucher: { select: { date: true, voucherNumber: true, entries: { select: { entryType: true, amountPaise: true, ledger: { select: { name: true } } } } } } },
    });
    // By the day: money received on a day is there for what is paid on it.
    const days = new Map<string, number>();
    for (const x of lines) days.set(x.voucher.date, (days.get(x.voucher.date) ?? 0) + (x.entryType === 'dr' ? 1 : -1) * Number(x.amountPaise));
    let run = opening, first: string | null = null, low = 0, lowDay = '';
    for (const [d, p] of [...days].sort((a, b) => a[0].localeCompare(b[0]))) {
      run += p;
      if (run < 0 && !first) first = d;
      if (run < low) { low = run; lowDay = d; }
    }
    if (!first) continue;
    // The same party paid the same amount twice within a day in cash: perhaps one payment told twice.
    const paid = lines.filter((x) => x.entryType === 'cr').map((x) => ({ n: x.voucher.voucherNumber, d: x.voucher.date, p: Number(x.amountPaise), to: x.voucher.entries.filter((e) => e.entryType === 'dr').map((e) => e.ledger.name).join('+') }));
    const twin = paid.flatMap((a, i) => paid.slice(i + 1).filter((b) => b.p === a.p && b.to === a.to && Math.abs(Date.parse(b.d) - Date.parse(a.d)) <= DAY).map((b) => `${a.n} and ${b.n}`));
    said.push(`${l.name} goes below zero on ${first} (lowest: minus ${inr(low)} on ${lowDay}). ${opening ? `It opened with ${inr(opening)}; a receipt or a withdrawal from the bank is not entered, or a payment was not made in cash.`
      : 'No opening cash was given: ask the client for the cash in hand on the first day, and for any receipt or bank withdrawal not entered.'}${twin.length ? ` Check for one payment entered twice: ${twin.slice(0, 3).join('; ')}.` : ''} No amount is assumed.`);
  }
  return { key: 'cash_below_zero', label: 'Cash paid out that Books never received', severity: 'high', count: said.length, detail: said.join(' ') || 'None.' };
}

const istDate = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

export interface BankCheck { ledger: string; on: string; statementPaise: number; booksPaise: number; notOnStatement: { what: string; paise: number }[]; notInBooks: { what: string; paise: number }[]; unexplainedPaise: number }

/**
 * Each bank's Books balance against the closing balance its latest statement prints, for the statement's last day. The
 * difference is explained by the entries only one side has; what is left over is said, never adjusted.
 */
export async function bankChecks(companyId: string): Promise<BankCheck[]> {
  const { firmId } = currentCtx(), tx = rawTx();
  const [co] = await tx.select({ clientId: deCompanies.clientId }).from(deCompanies).where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.id, companyId)));
  if (!co?.clientId) return [];
  const stmts = await tx.select({ account: bankStatements.bankAccountId, last4: bankAccounts.last4, end: bankStatements.periodEnd, closing: bankStatements.closingBalancePaise })
    .from(bankStatements).innerJoin(bankAccounts, eq(bankAccounts.id, bankStatements.bankAccountId))
    .where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, co.clientId), eq(bankStatements.parseStatus, 'parsed'), isNotNull(bankStatements.closingBalancePaise), isNotNull(bankStatements.periodEnd)))
    .orderBy(desc(bankStatements.periodEnd));
  const out: BankCheck[] = [];
  for (const s of stmts.filter((x, i) => stmts.findIndex((y) => y.account === x.account) === i)) {
    const on = istDate(s.end!);
    const banks = (await ledgerBalances(companyId, { to: on })).filter((b) => b.primaryGroupName === 'Bank Accounts' || b.groupName === 'Bank Accounts');
    const own = s.last4 ? banks.filter((b) => b.ledgerName.includes(s.last4!)) : banks;
    if (own.length !== 1) continue; // which ledger it is cannot be told: not compared
    const ledger = own[0]!;
    const lines = await prisma.bookkeepingVoucherEntry.findMany({
      where: { tallyCompanyId: companyId, ledger: { name: ledger.ledgerName }, voucher: { status: 'active', ...alive, date: { lte: on } } },
      select: { entryType: true, amountPaise: true, bankStatementLineId: true, voucherId: true, voucher: { select: { voucherNumber: true, date: true, narration: true } } },
    });
    const seen = new Set((await tx.select({ v: deCapturePostings.voucherId }).from(deCapturePostings).innerJoin(transactions, eq(transactions.id, deCapturePostings.transactionId))
      .where(and(eq(deCapturePostings.tallyCompanyId, companyId), isNotNull(deCapturePostings.voucherId), isNotNull(transactions.bankLineId)))).map((r) => r.v));
    const signed = (x: { entryType: string; amountPaise: unknown }) => (x.entryType === 'dr' ? 1 : -1) * Number(x.amountPaise);
    const notOnStatement = lines.filter((x) => !x.bankStatementLineId && !seen.has(x.voucherId)).map((x) => ({ what: `${x.voucher.voucherNumber} ${x.voucher.date}`, paise: signed(x) }));
    const waiting = await tx.select({ narration: transactions.narration, paise: transactions.amountPaise, dir: transactions.direction, at: transactions.txnAt }).from(transactions)
      .leftJoin(deCapturePostings, and(eq(deCapturePostings.transactionId, transactions.id), eq(deCapturePostings.tallyCompanyId, companyId)))
      .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, co.clientId), eq(transactions.accountId, s.account!), isNotNull(transactions.bankLineId),
        sql`${transactions.reviewState} not in ('rejected', 'duplicate')`, sql`${deCapturePostings.voucherId} is null`));
    const notInBooks = waiting.filter((w) => w.at && istDate(w.at) <= on).map((w) => ({ what: `${istDate(w.at!)} ${(w.narration ?? '').slice(0, 40)}`.trim(), paise: (w.dir === 'inflow' ? 1 : -1) * Number(w.paise ?? 0) }));
    const sum = (l: { paise: number }[]) => l.reduce((n, x) => n + x.paise, 0);
    out.push({ ledger: ledger.ledgerName, on, statementPaise: Number(s.closing), booksPaise: ledger.closingPaise, notOnStatement, notInBooks,
      unexplainedPaise: ledger.closingPaise - (Number(s.closing) + sum(notOnStatement) - sum(notInBooks)) });
  }
  return out;
}

async function bankAgainstStatement(companyId: string): Promise<BooksWarning> {
  const off = (await bankChecks(companyId)).filter((c) => c.statementPaise !== c.booksPaise);
  const money = (p: number) => `${p < 0 ? 'minus ' : ''}${inr(p)}`;
  const list = (what: string, l: { what: string; paise: number }[]) => (l.length ? ` ${what}: ${l.slice(0, 5).map((x) => `${x.what} ${money(x.paise)}`).join('; ')}${l.length > 5 ? ` and ${l.length - 5} more` : ''}.` : '');
  return {
    key: 'bank_statement_difference', label: 'Bank balance differs from the bank statement', severity: off.some((c) => c.unexplainedPaise) ? 'high' : 'medium', count: off.length,
    detail: off.map((c) => `${c.ledger} on ${c.on}: statement ${money(c.statementPaise)}, Books ${money(c.booksPaise)}.${list('In Books, not on the statement', c.notOnStatement)}${list('On the statement, not in Books', c.notInBooks)}${c.unexplainedPaise ? ` Not explained: ${money(c.unexplainedPaise)}; check the opening balance and the statement's missing days.` : ''}`).join(' ') || 'None.',
  };
}

/** Papers waiting for a person: their amounts are in no report yet, which is not an error of the books. */
async function waitingInReview(companyId: string): Promise<BooksWarning> {
  const { firmId } = currentCtx(), tx = rawTx();
  const [co] = await tx.select({ clientId: deCompanies.clientId }).from(deCompanies).where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.id, companyId)));
  const rows = co?.clientId ? await tx.select({ party: transactions.partyName, billNo: transactions.billNo, narration: transactions.narration, paise: transactions.amountPaise, tax: transactions.billTax }).from(transactions)
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, co.clientId), eq(transactions.reviewState, 'needs_review'))) : [];
  const total = rows.reduce((n, r) => n + Number(r.paise ?? 0), 0);
  return {
    key: 'waiting_in_review', label: 'Entries waiting in Review, not in these figures', severity: 'medium', count: rows.length,
    detail: rows.length ? `${inr(total)} in all: ${rows.slice(0, 5).map((r) => `${[r.party, r.billNo].filter(Boolean).join(' ') || (r.narration ?? 'entry').slice(0, 40)} ${inr(Number(r.paise ?? 0))}`).join('; ')}${rows.length > 5 ? ` and ${rows.length - 5} more` : ''}. Profit and balances change when they are approved.` : 'None.',
  };
}

/** Bills with GST in a client whose GST registration nobody has said: whether that GST may be claimed is not known. */
async function gstUnknown(companyId: string): Promise<BooksWarning> {
  const { firmId } = currentCtx(), tx = rawTx();
  const [c] = await tx.select({ gstin: clients.gstin, reg: clients.gstRegistration }).from(deCompanies).innerJoin(clients, eq(clients.id, deCompanies.clientId)).where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.id, companyId)));
  const unknown = !!c && !c.gstin?.trim() && !c.reg;
  const taxed = unknown ? await prisma.bookkeepingVoucherEntry.count({ where: { tallyCompanyId: companyId, ledger: { name: { in: ['Input CGST', 'Input SGST', 'Input IGST', 'Input Cess'] } }, voucher: { status: 'active', ...alive } } }) : 0;
  return {
    key: 'gst_registration_unknown', label: 'GST registration not set for this client', severity: 'high', count: taxed ? 1 : 0,
    detail: taxed ? `${taxed} line(s) claim input GST, but the client has no GSTIN and its GST registration is not set. In Clients → Settings choose Registered, Composition or Not registered: when it is not registered, that GST becomes part of the cost.` : 'None.',
  };
}

/** Old years sent in bulk: what waits before the start, how each year end agrees, and what each year still lacks. */
async function olderYears(companyId: string): Promise<BooksWarning[]> {
  const { firmId } = currentCtx();
  const [co] = await rawTx().select({ clientId: deCompanies.clientId }).from(deCompanies).where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.id, companyId)));
  const clientId = co?.clientId;
  const waiting = clientId ? await olderWaitingCtx(companyId, clientId) : { count: 0, why: '' };
  const ends = clientId ? await yearEndChecksCtx(companyId, clientId) : [];
  const years = clientId ? await yearsCtx(companyId, clientId) : [];
  const off = ends.filter((e) => e.differ.length || e.missing.length);
  const some = (l: string[], n: number) => `${l.slice(0, n).join('; ')}${l.length > n ? ` and ${l.length - n} more` : ''}`;
  return [
    { key: 'before_books_begin', label: 'Entries dated before Books begin', severity: 'high', count: waiting.count, detail: waiting.count ? `${waiting.count} entry(ies) are not in Books. ${waiting.why}` : 'None.' },
    {
      key: 'year_end_difference', label: 'Year-end balances differ from the client\'s own', severity: 'high', count: off.length,
      detail: ends.map((e) => `${e.asOf} (${e.fileName}): ${e.matched} agree${e.differ.length ? `; differ: ${some(e.differ, 5)}` : ''}${e.missing.length ? `; not in Books: ${some(e.missing, 5)}` : ''}.`).join(' ') || 'None.',
    },
    {
      key: 'years_received', label: 'Years with entries missing or not in Books', severity: 'medium', count: years.filter((y) => y.notPosted || y.review || y.emptyMonths.length).length,
      detail: years.map((y) => `${y.label}: ${y.entries} entries, ${y.inBooks} in Books${y.review ? `, ${y.review} in Review` : ''}${y.notPosted ? `, ${y.notPosted} not posted` : ''}${y.emptyMonths.length ? `, nothing for ${some(y.emptyMonths, 6)}` : ''}.`).join(' ') || 'None.',
    },
  ];
}

export async function booksWarnings(companyId: string, to?: string | null): Promise<BooksWarning[]> {
  const over = await taxOverpaid(companyId, to);
  return [
    await openings(companyId),
    {
      key: 'tax_overpaid', label: 'Tax paid beyond what Books owes', severity: 'high', count: over.length,
      detail: over.map((o) => `${o.ledger}: ${inr(o.paise)} more was paid than Books owes. A deduction or a bill may not be entered yet, or too much was paid.`).join(' ') || 'None.',
    },
    await capitalTwice(companyId),
    await remarksChanged(companyId),
    await stockNotCounted(companyId, to),
    await cashBelowZero(companyId, to),
    await bankAgainstStatement(companyId),
    await waitingInReview(companyId),
    ...(await olderYears(companyId)),
    await gstUnknown(companyId),
  ];
}
