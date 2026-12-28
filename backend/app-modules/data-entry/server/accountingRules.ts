/**
 * Bookkeeping rules applied when an entry is about to be posted to Books — after it was read, and after the shared
 * posting rules wrote its voucher. They need what neither of those knows: what Books already holds (an outstanding
 * expense, a prepaid, an asset, a deposit) and what a person wrote when they cleared a doubt. Nothing here changes how
 * a message is read, and a voucher already in Books is never posted again because of a rule here (see autoBooks: the
 * fingerprint is of the entry as read).
 *
 * A fact that is missing is never made up: the entry waits with the reason, and posts once the detail is written in
 * its remarks / narration.
 */
import { interpretCaption, type CaptionIntent } from '@ledgerlens/core/caption';
import type { AccountingIntent } from '@ledgerlens/core/caption-accounting';
import { parseTextEntry, type OwnAccount } from '@ledgerlens/core';
import type { BookEntry } from '@ledgerlens/core/books-model';
import { EXPENSE_HEAD_WORDS, MORE_HEAD_WORDS } from '@ledgerlens/core/expense-heads';
import { classLedgerFor } from '@ledgerlens/core/asset-class';
import { narrationParts, pickKnownName } from '@ledgerlens/core/bank-narration';
import { costSaid } from '@ledgerlens/core/cost-phrases';
import { inEnglish } from '@ledgerlens/core/tanglish';
import { boughtToKeep, saidHead, namesKept } from './saidHeads';
import { DEFAULT_EXPENSE, UNKNOWN_PARTY, headFromCaption, partyFromNarration, type AuditosRows, type KnownParty } from '../../ledger/ui/auditos-export';
import { DOUBTS, billReference, instalmentSplit } from '../../ledger/server/doubts';
import type { BooksLedgers } from './messageVouchers';
import { ownHead } from './ownHead';
import { byDirection } from './byDirection';
import { goodsUsed, purchasePurpose } from './purchasePurpose';
import { buying, plainBuying } from './buyWords';
import { saleMeaning, soldNow } from './saleMeaning';
import { asPurchaseVouchers, namesPurchase, saysBought } from './newPurchase';
import { nameWords, sameName } from './partyNameMatch';

type Ledger = { name: string; under: string };
/** `hold`: the question this entry is sent to Review with (a flag of core/validate), instead of only not being posted. */
export type Ruled = AuditosRows & { hold?: string };
export interface RuleContext {
  entry: BookEntry;
  meaning?: AccountingIntent;
  /** what a person wrote to clear the doubt (null: nothing) */
  clarified: string | null;
  flags: readonly string[];
  clientName: string;
  /** what the client's own sales bills say it sells */
  sells: string;
  accounts: readonly OwnAccount[];
  books: BooksLedgers;
  /** Dr-positive balance of a ledger, the smaller of the entry's date and today: what is really still open. */
  openBalance(ledger: string): Promise<number>;
  /** Whether one active entry on this side of the account, other than this one, is of exactly this amount. */
  hasEntryOf(ledger: string, side: 'dr' | 'cr', paise: number): Promise<boolean>;
  /** Dr-positive balance of a ledger today, whatever the date of the entry. */
  balanceNow(ledger: string): Promise<number>;
  /** how many times the ledger was debited, its opening included */
  debits(ledger: string): Promise<number>;
  runsPayroll: boolean;
  /** the purchase this pays for is in the Ledger already, as the supplier's own bill (see newPurchase) */
  paysBill?: boolean;
  /** is the payroll of 'YYYY-MM' posted? */
  payrollPosted(month: string): Promise<boolean>;
  /** the expense / purchase ledger a supplier's bill was booked to (null: not in Books, or split over several) */
  billHead(party: string, billNo: string): Promise<{ name: string; under: string } | null>;
  /** the voucher by which the payroll screen already paid the salaries of one of these months, if any */
  paidByPayroll(months: string[]): Promise<string | null>;
  /** groups that hold fixed assets: Fixed Assets and every group under it, in lower case */
  fixedGroups: ReadonlySet<string>;
  /** has a person approved the entry? */
  reviewed: boolean;
  /** is the money seen on the bank statement? */
  onStatement: boolean;
  /** what each bank account opens with, and from which day */
  openings: readonly { ledger: string; paise: number; date: string | null }[];
  /** the GSTIN a party has in Books */
  gstinOf(ledger: string): string | null;
  /** a TDS journal already in Books for this party and amount, near this day */
  tdsJournal(party: string, paise: number, day: string): Promise<string | null>;
  /** writes the voucher with the shared posting rules */
  build(entry: BookEntry, meaning: AccountingIntent | undefined, settles: boolean): AuditosRows;
}

const EXPENSES = 'Indirect Expenses', INCOMES = 'Indirect Incomes', ASSETS = 'Current Assets', LIABILITIES = 'Current Liabilities';
const LEDGER = 4, SIDE = 5, AMOUNT = 6;
const rupees = (p: number) => (p / 100).toFixed(2);
const inr = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
const paise = (s: string) => Math.round(Number(s) * 100);
const title = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
const tidy = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const plain = (...s: (string | null | undefined)[]) => ` ${s.filter(Boolean).join(' ').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;
const isExpense = (under: string) => /expense/i.test(under);
const fail = (error: string, hold?: string): Ruled => ({ ledgers: [], vouchers: [], voucherCount: 0, bills: [], errors: [error], ...(hold ? { hold } : {}) });
/** A question a person answers by approving the entry that asks it. */
const answered = (c: RuleContext, flag: string) => c.reviewed && c.flags.includes(flag);
const isFixed = (c: RuleContext, l: Ledger) => c.fixedGroups.has(l.under.toLowerCase());

// ---------------------------------------------------------------- names
export { sameName };

/** The customers / suppliers a payment may settle: those that are the named party, never one that only sounds like it. */
export function partiesNamed(parties: KnownParty[], e: BookEntry, settles: boolean): KnownParty[] {
  if (e.source === 'statement' && !tidy(e.partyName)) {
    // A bank line: whichever piece of it is a known name (banks run names together, cut them, and print them in any order).
    const known = parties.map((p) => p.name);
    const hit = new Set(narrationParts(e.narration).names.map((n) => pickKnownName(n, known)).filter((n): n is string => !!n));
    if (hit.size === 1) return parties.filter((p) => hit.has(p.name));
  }
  const who = tidy(e.partyName) || (e.source === 'statement' ? partyFromNarration(e.narration) ?? '' : '');
  if (!who) return parties;
  const exact = parties.filter((p) => sameName(p.name, who) === 'same');
  if (exact.length) return exact;
  const enough = (n: string) => settles || (e.source !== 'text' && Math.min(nameWords(n).length, nameWords(who).length) >= 2);
  const near = parties.filter((p) => sameName(p.name, who) === 'maybe' && enough(p.name));
  return new Set(near.map((p) => p.name)).size === 1 ? near : [];
}

// ---------------------------------------------------------------- rows
const entryKey = (e: BookEntry) => e.shortId || e.id;
const dayOf = (e: BookEntry) => new Date(new Date(e.txnAt).getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** A voucher of the given lines, in the rows the shared posting rules write. */
function voucher(e: BookEntry, type: string, lines: (Ledger & { side: 'dr' | 'cr'; paise: number })[], note: string): AuditosRows {
  const used = lines.filter((l) => l.paise > 0);
  return {
    ledgers: [...new Map(used.map((l) => [l.name.toLowerCase(), l])).values()].map((l) => [l.name, l.under, '0', 'dr', '', '', '']),
    vouchers: used.map((l) => [entryKey(e), type, dayOf(e), '', l.name, l.side, rupees(l.paise), note, e.utr ?? '']),
    voucherCount: 1, bills: [], errors: [],
  };
}
const noteOf = (r: AuditosRows) => r.vouchers[0]?.[7] ?? '';

/** The same voucher with its one line on `from` moved to these ledgers (they add up to that line). */
function moved(r: AuditosRows, from: string, to: (Ledger & { paise: number })[]): AuditosRows {
  const used = to.filter((t) => t.paise > 0);
  const others = r.ledgers.filter((l) => l[0] !== from && !used.some((t) => t.name.toLowerCase() === l[0]!.toLowerCase()));
  return {
    ...r,
    ledgers: [...others, ...used.map((t) => [t.name, t.under, '0', 'dr', '', '', ''])],
    vouchers: r.vouchers.flatMap((v) => (v[LEDGER] === from ? used.map((t) => v.map((c, i) => (i === LEDGER ? t.name : i === AMOUNT ? rupees(t.paise) : c))) : [v])),
    bills: r.bills.filter((b) => b.ledger !== from),
  };
}

/** The Books' own ledger under these groups whose name fits; null for none, 'many' when two do. */
function ledgerLike(books: BooksLedgers, name: RegExp, under: RegExp): Ledger | 'many' | null {
  const hits = [...books.values()].filter((l) => under.test(l.under) && name.test(l.name.toLowerCase()));
  return hits.length === 1 ? hits[0]! : hits.length ? 'many' : null;
}

// ---------------------------------------------------------------- outstanding expenses
const OWED_WORDS = /\b(payable|outstanding|accrued|provision( for)?|expenses?|a\/?c|due|paid)\b/gi;
const baseHead = (name: string) => tidy(name.replace(OWED_WORDS, ' '));
/** Where "Rent Payable" may be kept: with the other dues, or among the creditors so that Payables lists it. */
const OWED_GROUP = /current liabilities|provision|sundry creditors/i;
const SAID_OWED = / (outstanding|payable|accrued) /;

/**
 * Money paid for an expense Books already owes. The payment first clears what is still owed and no more; what is left
 * is this period's expense — never the same expense twice, never a payable settled beyond its balance.
 */
async function settleOwed(r: AuditosRows, text: string, c: RuleContext): Promise<AuditosRows> {
  const dr = r.vouchers.filter((v) => v[SIDE] === 'dr');
  if (r.vouchers[0]?.[1] !== 'Payment' || dr.length !== 1 || r.vouchers.length !== 2) return r;
  const line = dr[0]!, name = line[LEDGER]!, amount = paise(line[AMOUNT]!);
  const under = r.ledgers.find((l) => l[0] === name)?.[1] ?? '';
  const owing = OWED_GROUP.test(under) && /\b(payable|outstanding)\b/i.test(name);
  if (!isExpense(under) && !owing) return r;
  const head = baseHead(name) || name;
  const pay = /\b(salar(y|ies)|wages?|payroll)\b/i.test(head);
  const wages = pay && / wages? /.test(text) && !/ salar(y|ies) /.test(text);
  const esc = head.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = !pay ? new RegExp(`^((outstanding|accrued) ${esc}( expenses?)?|(provision for )?${esc}( expenses?)? (payable|outstanding)( a/?c)?|provision for ${esc}( expenses?)?)$`)
    : wages && !c.runsPayroll ? /^(outstanding wages|wages (payable|outstanding)( a\/?c)?)$/ : /^(outstanding salar(y|ies)|salar(y|ies) (payable|outstanding)( a\/?c)?|wages payable)$/;
  const said = SAID_OWED.test(text);
  let hit = ledgerLike(c.books, re, OWED_GROUP);
  if (!hit && said && !pay) {
    // The head may be read shorter than the message says it ("audit fees payable" → Fees): the one payable it names in full.
    const named = [...c.books.values()].filter((l) => OWED_GROUP.test(l.under) && /\b(payable|outstanding|provision)\b/i.test(l.name)
      && baseHead(l.name) && plain(baseHead(l.name)).trim().split(' ').every((w) => text.includes(` ${w} `)));
    hit = named.length === 1 ? named[0]! : named.length ? 'many' : null;
  }
  if (hit === 'many') return fail(`Books has more than one payable ledger for ${head}: post it by hand. Not posted`);
  // A month's payroll is dated at its end, often after the salary was paid: what it still owes today is what counts.
  const owed = hit ? Math.max(-(await (pay && c.runsPayroll ? c.balanceNow(hit.name) : c.openBalance(hit.name))), 0) : 0;
  if (hit && owed >= amount) return moved(r, name, [{ ...hit, paise: amount }]);
  if (pay && c.runsPayroll) {
    // The payroll screen already paid these salaries from a bank or cash: the same money is not taken out twice.
    const day = dayOf(c.entry), before = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 2, 1)).toISOString().slice(0, 7);
    const paid = / advance /.test(text) ? null : await c.paidByPayroll([day.slice(0, 7), before]);
    if (paid) return fail(`Payroll already paid these salaries in Books (${paid}), and only ${inr(owed)} is still owed: this payment would be counted twice. If it is the same money, reject this entry or cancel ${paid}; if it is an advance, write "salary advance" in the remarks. Not posted`);
    // The month's payroll is not in Books yet: it will owe this salary when it is posted, so the payment waits on it.
    if (!(await c.payrollPosted(dayOf(c.entry).slice(0, 7)))) return r;
    return moved(r, name, [...(hit ? [{ ...hit, paise: owed }] : []), { name: 'Salary Advance', under: ASSETS, paise: amount - owed }]);
  }
  if (said) {
    return fail(owed > 0
      ? `The message says this pays outstanding ${head}, but only ${inr(owed)} is outstanding in Books and ${inr(amount)} was paid: write what the other ${inr(amount - owed)} was for. Not posted`
      : `The message says this pays outstanding ${head}, but Books has nothing outstanding for it: enter what was owed first, or write in the remarks that it is this month's expense. Not posted`);
  }
  if (!owing && !owed) return r;
  // An expense of the books' own usual name ("Salary"), not the payable the shared rule chose.
  const expense: Ledger = !owing ? { name, under } : wages && c.books.has('wages') ? c.books.get('wages')! : { name: pay ? 'Salary' : head, under: EXPENSES };
  return moved(r, name, [...(hit ? [{ ...hit, paise: owed }] : []), { ...expense, paise: amount - owed }]);
}

/**
 * Money paid to a supplier Books already owes ("November rent paid to X", with X's rent bill entered): the cost is on
 * the bill, so the payment clears what is owed and only the rest is a new expense. Null: nothing is owed to them.
 */
async function settleSupplier(r: AuditosRows, e: BookEntry, c: RuleContext): Promise<AuditosRows | null> {
  const who = tidy(e.partyName), dr = r.vouchers.filter((v) => v[SIDE] === 'dr');
  if (!who || r.vouchers[0]?.[1] !== 'Payment' || dr.length !== 1 || r.vouchers.length !== 2) return null;
  const name = dr[0]![LEDGER]!, under = r.ledgers.find((l) => l[0] === name)?.[1] ?? '', amount = paise(dr[0]![AMOUNT]!);
  if (!isExpense(under)) return null;
  const theirs = [...c.books.values()].filter((l) => /^sundry creditors$/i.test(l.under) && sameName(l.name, who) === 'same');
  if (theirs.length !== 1) return null;
  const owed = Math.max(-(await c.openBalance(theirs[0]!.name)), 0);
  if (!owed) return null;
  return moved(r, name, [{ name: theirs[0]!.name, under: theirs[0]!.under, paise: Math.min(owed, amount) }, ...(amount > owed ? [{ name, under, paise: amount - owed }] : [])]);
}

// ---------------------------------------------------------------- what the words say
const SKIP = new Set(['paid', 'for', 'the', 'a', 'of', 'to', 'in', 'by', 'from', 'office', 'shop', 'cash', 'bank', 'upi', 'gpay', 'neft', 'rs', 'amount', 'expense', 'expenses', 'and', 'account', 'year', 'month', 'months', 'this', 'next', 'advance', 'premium']);
/** "prepaid insurance", "insurance paid in prepaid": the expense paid ahead. */
function prepaidOf(text: string): string | null {
  const ws = text.trim().split(' ');
  const i = ws.indexOf('prepaid');
  if (i < 0) return null;
  const word = (w: string | undefined) => !!w && !SKIP.has(w) && !/\d/.test(w);
  for (const w of [ws[i + 1], ws[i + 2], ws[i - 1], ws[i - 2]]) if (word(w)) return title(w!);
  return null;
}

const ASSET_WORDS = /\b(furniture|fixtures?|machine(ry|s)?|equipments?|computers?|laptops?|printers?|generators?|air conditioners?|vehicles?|cars?|bikes?|scooters?|lorry|tempo|van|tools|plant)\b/;
/** Words for many things at once: one ledger holds them all, so its balance is not the cost of what was sold. */
const COLLECTIVE = /\b(furniture|fixtures?|machinery|machines|equipments?|tools|plant|computers|laptops|printers|vehicles|cars|bikes)\b/;

const DEP_NAME = /\b(acc(umulated)?\.? *dep|depreciation)/i;
/** The client's own ledger for what an asset's sale made or lost, else the usual one. */
function resultLedger(c: RuleContext, kind: 'profit' | 'loss'): Ledger {
  const own = ledgerLike(c.books, new RegExp(`^(${kind === 'profit' ? 'profit|gain' : 'loss'}) on (the )?(sale|disposal) of (fixed )?assets?`), kind === 'profit' ? /income/i : /expense/i);
  return own && own !== 'many' ? own : kind === 'profit' ? { name: 'Profit on Sale of Assets', under: INCOMES } : { name: 'Loss on Sale of Assets', under: EXPENSES };
}
const fixedLedgers = (c: RuleContext) => [...c.books.values()].filter((l) => isFixed(c, l) && !DEP_NAME.test(l.name));

/** What leaves the books with an asset: its cost and its depreciation so far — from Books when they leave no doubt, else as written. */
async function assetWorth(ledger: Ledger, words: string, pooled: boolean, c: RuleContext): Promise<{ cost: number; dep: number; depLedger: Ledger | null } | { error: string }> {
  const figure = (w: string) => { const m = new RegExp(`\\b${w}\\b[^\\d]{0,20}?(\\d[\\d,]*(?:\\.\\d{1,2})?)`).exec(words); return m ? Math.round(Number(m[1]!.replace(/,/g, '')) * 100) : null; };
  let cost = figure('cost'), dep = figure('depreciation');
  const held = Math.max(await c.openBalance(ledger.name), 0);
  const depLedgers = [...c.books.values()].filter((l) => isFixed(c, l) && /\bacc(umulated)?\.? *dep/i.test(l.name));
  const mine = assetWords(ledger.name);
  const depOwn = depLedgers.filter((l) => mine.some((w) => assetWords(l.name).includes(w)));
  const depLedger = depOwn.length === 1 ? depOwn[0]! : depLedgers.length === 1 ? depLedgers[0]! : null;
  const depHeld = depLedger ? Math.max(-(await c.openBalance(depLedger.name)), 0) : 0;
  if (cost == null && !pooled && (await c.debits(ledger.name)) === 1) cost = held;
  if (dep == null && cost != null && cost === held && (depOwn.length === 1 || fixedLedgers(c).length === 1)) dep = depHeld;
  if (dep == null && !depLedgers.length) dep = 0;
  if (cost == null || dep == null || cost <= 0) return { error: `This sells an asset (${ledger.name}): its cost and the depreciation so far are needed to work out the profit or loss. Write them in the remarks, for example "cost 10000 depreciation 7500". Not posted` };
  if (cost > held) return { error: `The cost given (${inr(cost)}) is more than ${ledger.name} holds in Books (${inr(held)}). Not posted` };
  if (dep > cost || dep > depHeld) return { error: `The depreciation given (${inr(dep)}) is more than Books holds for it (${inr(Math.min(depHeld, cost))}). Not posted` };
  return { cost, dep, depLedger };
}

/** The words that tell one asset from another ("Lathe Machine" → lathe); a name of general words only keeps them. */
const GENERAL = new Set(['machine', 'equipment', 'plant', 'tool', 'asset', 'fixed', 'office', 'factory', 'shop', 'old', 'new', 'used', 'other', 'and', 'the', 'for', 'of', 'ac', 'accumulated', 'acc', 'dep', 'depreciation', 'provision', 'on', 'less']);
const stemOf = (w: string) => w.replace(/(inery|ines)$/, 'ine').replace(/ies$/, 'y').replace(/([^s])s$/, '$1');
function assetWords(name: string): string[] {
  const all = nameWords(name).filter((w) => w.length > 2).map(stemOf);
  const own = all.filter((w) => !GENERAL.has(w));
  return own.length ? own : all.filter((w) => !['fixed', 'asset', 'other', 'and', 'the', 'for', 'accumulated', 'acc', 'dep', 'depreciation', 'provision', 'less'].includes(w));
}
const WORN = / (old|used|second hand|secondhand|scrapped|disposed|disposal) (?!(in|for|by|with|on|as|to|at) )/;
/** Work on, parts of or hire of a thing is not the thing itself. */
const NOT_THE_THING = / (repairs?|repairing|servic(e|es|ing)|job ?work|labour|maintenance|rent|rental|hire|hiring|spares?|parts?|accessor(y|ies)|cleaning|washing|installation|charges|consumables?|training) /;
const UNIT = new Set(['no', 'nos', 'qty', 'pcs', 'pc', 'unit', 'set', 'one', 'sale', 'sold', 'of', 'the', 'our', 'old', 'used', 'model', 'make', 'sr', 'serial']);

/**
 * A tax invoice for an asset of the business. Its customer, its GST and its round-off stay as printed; the price is never
 * sales: the asset's cost and depreciation leave the books and the difference is the profit or loss on it.
 */
async function assetInvoice(e: BookEntry, c: RuleContext, usual: AuditosRows): Promise<Ruled | null> {
  const b = e.bill!;
  if (usual.errors.length || / (ordinary sale|not an asset|stock in trade|trading goods|regular sale) /.test(plain(c.clarified))) return null;
  const item = plain(e.narration, e.caption, b.assetName);
  if (NOT_THE_THING.test(item)) return null;
  const said = item.trim().split(' ').map(stemOf);
  const fits = fixedLedgers(c).map((l) => ({ l, n: assetWords(l.name).filter((w) => said.includes(w)).length })).filter((x) => x.n > 0);
  const best = Math.max(0, ...fits.map((x) => x.n)), byName = fits.filter((x) => x.n === best).map((x) => x.l);
  // Books that keep one ledger for a class ("Computers & Peripherals") hold the printer there.
  const block = byName.length ? null : classLedgerFor(item.trim(), fixedLedgers(c));
  const hits = byName.length ? byName : block ? [block] : [];
  const worn = WORN.test(item) || / fixed assets? /.test(item), noun = ASSET_WORDS.exec(item)?.[0] ?? null;
  // Nothing says it is second-hand: only an item that is the asset's own name and nothing more is taken for the asset.
  const named = byName.length === 1 && said.filter((w) => w.length > 2 && !/\d/.test(w) && !UNIT.has(w) && !GENERAL.has(w)).every((w) => assetWords(hits[0]!.name).includes(w));
  if (!b.asset && !(worn && (hits.length || noun)) && !named) return null;
  const trades = plain(c.sells, c.clientName).split(' ').map(stemOf);
  if (!b.asset && !/ fixed assets? /.test(item) && (byName.length === 1 ? assetWords(byName[0]!.name) : [stemOf(noun ?? '')]).some((w) => trades.includes(w))) return null; // what the client trades in
  if (!hits.length) return fail(`This invoice sells an asset of the business${noun ? ` (${noun})` : ''}, but Books has none like it under Fixed Assets: enter the asset and its cost first, or write "ordinary sale" in the remarks if it is goods. Not posted`, 'ASSET_SALE_UNCLEAR');
  if (hits.length > 1) return fail(`This invoice sells an asset, and Books has more than one it could be (${hits.slice(0, 3).map((l) => l.name).join(', ')}): post it by hand. Not posted`, 'ASSET_SALE_UNCLEAR');
  const sale = usual.vouchers.filter((v) => v[SIDE] === 'cr' && /^sales accounts$/i.test(usual.ledgers.find((l) => l[0] === v[LEDGER])?.[1] ?? ''));
  if (sale.length !== 1) return fail('This invoice sells an asset and its price is not one figure: post it by hand. Not posted', 'ASSET_SALE_UNCLEAR');
  const ledger = hits[0]!, worth = await assetWorth(ledger, `${c.clarified ?? ''}`.toLowerCase(), COLLECTIVE.test(ledger.name.toLowerCase()), c);
  if ('error' in worth) return fail(worth.error, 'ASSET_SALE_UNCLEAR');
  const price = paise(sale[0]![AMOUNT]!), result = price - (worth.cost - worth.dep);
  const line = (l: Ledger, side: 'dr' | 'cr', amount: number) => ({ l, side, amount });
  const add = [
    ...(worth.dep ? [line(worth.depLedger!, 'dr', worth.dep)] : []),
    line(resultLedger(c, 'loss'), 'dr', Math.max(-result, 0)),
    line(ledger, 'cr', worth.cost),
    line(resultLedger(c, 'profit'), 'cr', Math.max(result, 0)),
  ].filter((x) => x.amount > 0);
  return {
    ...usual,
    ledgers: [...usual.ledgers.filter((l) => l[0] !== sale[0]![LEDGER]), ...add.map((x) => [x.l.name, x.l.under, '0', 'dr', '', '', ''])],
    vouchers: usual.vouchers.flatMap((v) => (v === sale[0] ? add.map((x) => v.map((cell, i) => (i === LEDGER ? x.l.name : i === SIDE ? x.side : i === AMOUNT ? rupees(x.amount) : cell))) : [v])),
  };
}

/** The sale of a fixed asset: its cost and depreciation leave the books, and the profit or loss is booked. */
async function disposal(text: string, e: BookEntry, c: RuleContext): Promise<AuditosRows | null> {
  if (!/ (sold|sale of|sale|disposed|scrapped) /.test(text) || / (purchased?|bought) /.test(text)) return null;
  const noun = ASSET_WORDS.exec(text)?.[0];
  if (!noun) return null;
  const stem = noun.replace(/(ry|s)$/, '');
  const old = / (old|used|second hand|scrap|scrapped|disposed|our|office) /.test(text);
  if (!old && new RegExp(`\\b${stem}`).test(plain(c.sells, c.clientName))) return null; // what the client trades in
  const candidates = fixedLedgers(c).filter((l) => new RegExp(`\\b${stem}`).test(l.name.toLowerCase()));
  const ledger = candidates.length === 1 ? candidates[0]! : null;
  if (!ledger && !old) return null;
  if (!ledger) return fail(candidates.length
    ? `Books has more than one ${noun} under Fixed Assets: post this sale by hand. Not posted`
    : `This sells an asset of the business (${noun}), but Books has no ${noun} under Fixed Assets: enter the asset and its cost first. It is not an ordinary sale. Not posted`);
  if (/ gst /.test(text)) return fail('The sale of an asset with GST needs its tax invoice: post it from the invoice. Not posted');
  const worth = await assetWorth(ledger, `${c.clarified ?? ''} ${e.caption ?? ''} ${e.narration ?? ''}`.toLowerCase(), COLLECTIVE.test(noun), c);
  if ('error' in worth) return fail(worth.error);
  const { cost, dep, depLedger } = worth;
  const got = e.amountPaise, result = got - (cost - dep);
  // Who pays: the bank or cash the shared rules chose, or the buyer when nothing was received yet.
  const usual = c.build({ ...e, bill: null, direction: 'in', toLedger: ledger }, undefined, false);
  const onCredit = !!e.bill && !e.isCash;
  if (onCredit && !tidy(e.partyName)) return fail('The message does not name who bought the asset: add the party. Not posted');
  if (usual.errors.length) return usual;
  const into = usual.vouchers.find((v) => v[SIDE] === 'dr')!;
  const debit: Ledger = onCredit ? { name: tidy(e.partyName), under: 'Sundry Debtors' } : { name: into[LEDGER]!, under: usual.ledgers.find((l) => l[0] === into[LEDGER])?.[1] ?? 'Bank Accounts' };
  return voucher(e, onCredit ? 'Journal' : 'Receipt', [
    { ...debit, side: 'dr', paise: got },
    ...(dep ? [{ ...depLedger!, side: 'dr' as const, paise: dep }] : []),
    { ...resultLedger(c, 'loss'), side: 'dr', paise: Math.max(-result, 0) },
    { ...ledger, side: 'cr', paise: cost },
    { ...resultLedger(c, 'profit'), side: 'cr', paise: Math.max(result, 0) },
  ], noteOf(usual));
}

/** Deposits: money that comes back (an asset), or that must be given back (a liability). */
async function depositLedger(text: string, e: BookEntry, c: RuleContext): Promise<{ to: Ledger } | { error: string } | null> {
  if (/ (fixed deposits?|fdr?) /.test(text)) {
    if (/ interest /.test(text)) return null;
    return { to: [...c.books.values()].find((l) => /\bfixed deposits?\b/i.test(l.name) && /investment|asset/i.test(l.under)) ?? { name: 'Fixed Deposit', under: 'Investments' } };
  }
  if (!/ (security|caution|rental|rent|tender|earnest money|eb|electricity) deposits? | deposits? (paid )?for (the )?(office|shop|building|godown|rent|premises|tender) /.test(text)) return null;
  const back = / (refund|refunded|returned|return|back) /.test(text);
  const given: Ledger = [...c.books.values()].find((l) => /\b(security|caution|rental?) deposits?\b/i.test(l.name) && /asset|deposit/i.test(l.under)) ?? { name: 'Security Deposit', under: ASSETS };
  const taken: Ledger = [...c.books.values()].find((l) => /\bdeposits?\b/i.test(l.name) && l.under === LIABILITIES) ?? { name: 'Security Deposits Received', under: LIABILITIES };
  const to = (e.direction === 'out') === back ? taken : given;
  if (back) {
    const held = Math.abs(await c.openBalance(to.name));
    if (held < e.amountPaise) return { error: `The message says a deposit came back, but Books holds ${inr(held)} on ${to.name} and this is ${inr(e.amountPaise)}. Not posted` };
  }
  return { to };
}

/** The accrued income this receipt brings in: that asset goes down, the income is not booked again. */
async function accruedReceived(text: string, e: BookEntry, c: RuleContext): Promise<{ to: Ledger } | { error: string } | null> {
  if (e.direction !== 'in' || !/ (accrued|outstanding|receivable) /.test(text)) return null;
  const kind = / (interest|commission|rent|dividend|royalty|discount) /.exec(text)?.[1];
  if (!kind) return null;
  const hit = ledgerLike(c.books, new RegExp(`(^|\\b(accrued|outstanding) )${kind}( income)? (receivable|accrued)|^accrued ${kind}`), /asset|receivable/i);
  if (hit === 'many') return { error: `Books has more than one ledger for accrued ${kind}: post it by hand. Not posted` };
  const due = hit ? Math.max(await c.openBalance(hit.name), 0) : 0;
  if (!hit || due < e.amountPaise) return { error: `The message says this is accrued ${kind}, but Books has ${inr(due)} receivable for it and ${inr(e.amountPaise)} came in. Not posted` };
  return { to: hit };
}

export const RCM_PAYABLE: Ledger = { name: 'GST Payable on Reverse Charge', under: 'Duties & Taxes' };
const RCM = / (rcm|reverse charge) /;
/** A GST payment: the tax owed on reverse charge is its own liability, cleared by its own payment. */
async function gstPayment(text: string, e: BookEntry, c: RuleContext): Promise<AuditosRows | null> {
  const isGst = e.toLedger?.name === 'GST Payable' || (RCM.test(text) && / (gst|tax|challan) /.test(text)) || / (gst|rcm) challan /.test(text);
  if (!isGst || e.direction !== 'out') return null;
  const rcm = [...c.books.values()].find((l) => /\b(reverse charge|rcm)\b/i.test(l.name) && !/\b(input|itc)\b/i.test(l.name) && /duties|liabilit/i.test(l.under));
  const owed = rcm ? Math.max(-(await c.openBalance(rcm.name)), 0) : 0;
  const said = RCM.test(text);
  if (!said && !owed) return null;
  const usual = c.books.get('gst payable');
  const gst = usual ? Math.max(-(await c.openBalance(usual.name)), 0) : 0;
  const pay = (to: (Ledger & { paise: number })[]) => {
    const r = c.build({ ...e, toLedger: to[0]! }, undefined, false);
    return r.errors.length ? r : moved(r, to[0]!.name, to);
  };
  if (said) {
    if (owed < e.amountPaise) return fail(`This pays GST on reverse charge, but Books owes ${inr(owed)} of it and ${inr(e.amountPaise)} was paid: enter the reverse-charge bill first. Not posted`);
    return pay([{ ...rcm!, paise: e.amountPaise }]);
  }
  // The challan does not say which: only figures that leave no doubt decide.
  if (e.amountPaise === owed && gst !== owed) return pay([{ ...rcm!, paise: owed }]);
  if (gst > 0 && e.amountPaise === owed + gst) return pay([{ ...usual!, paise: gst }, { ...rcm!, paise: owed }]);
  return null;
}

export const TDS_PAYABLE: Ledger = { name: 'TDS Payable', under: 'Duties & Taxes' };
/**
 * "fees 10000 less TDS 1000, paid 9000": what the bill was, what was kept back and what was paid. Only from figures the
 * words print: the deduction, and the bill before it. Nothing is worked out from a rate.
 */
export function tdsSplit(words: string | null | undefined, amountPaise: number): { grossPaise: number; tdsPaise: number; netPaise: number } | null {
  const t = (words ?? '').toLowerCase().replace(/\b\d+(\.\d+)?\s*(%|percent)/g, ' ').replace(/\b(u\/s|section|sec)?\s*19\d[a-z]{1,3}\b/g, ' ');
  if (!/\b(tds|tax deducted)\b/.test(t)) return null;
  const NUM = '(\\d[\\d,]*(?:\\.\\d{1,2})?)', fill = '(?:\\s|[:=@,-]|rs\\.?|inr|₹|\\bof\\b|\\bis\\b|\\bwas\\b|\\bamount\\b|\\bdeducted\\b|\\(|\\))*';
  const m = new RegExp(`\\b(?:tds|tax deducted)${fill}${NUM}`).exec(t) ?? new RegExp(`${NUM}${fill}(?:\\b(?:as|towards|for)\\s+)?(?:tds|tax deducted)\\b`).exec(t);
  if (!m) return null;
  const value = (s: string) => Math.round(Number(s.replace(/,/g, '')) * 100);
  const tds = value(m[1]!), rest = t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length);
  const others = new Set([...rest.matchAll(new RegExp(`(?<![\\w/-])${NUM}(?![\\w/-])`, 'g'))].map((x) => value(x[1]!)));
  if (!(tds > 0)) return null;
  const gross = others.has(amountPaise + tds) ? amountPaise + tds
    : others.has(amountPaise) && (others.has(amountPaise - tds) || /\b(gross|bill (amount|value)|invoice (amount|value)|total bill)\b/.test(t)) ? amountPaise : null;
  return gross != null && tds < gross ? { grossPaise: gross, tdsPaise: tds, netPaise: gross - tds } : null;
}
const AFTER_TDS = / (after|less|net of|minus|deducting|deducted) (the )?tds | tds (was |is )?deducted /;

const withoutTds = (s: string | null | undefined): string | null => (s == null ? null
  : tidy(s.replace(/\b(after|less|net of|minus|deducting|deducted|with)?\s*(the\s+)?(tds|tax deducted)\b(\s+(deducted|deduction|amount|of|is|was))*/gi, ' ')
    .replace(/\b(gross|bill|invoice)( (amount|value))?\s+(rs\.?|₹)?\s*\d[\d,.]*/gi, ' ').replace(/(rs\.?|₹|@)?\s*(?<![\w/-])\d[\d,]*(\.\d+)?\s*%?(?![\w/-])/gi, ' ').replace(/\b(u\/s|section)\b|\b19\d[a-z]{1,3}\b/gi, ' ')) || null);

/** The payment as made (net), with the tax kept back added to what was settled and owed to the government. */
async function withTds(r: Ruled, split: { tdsPaise: number }, said: string, e: BookEntry, c: RuleContext): Promise<Ruled> {
  if (r.errors.length || !r.vouchers.length) return r;
  const dr = r.vouchers.filter((v) => v[SIDE] === 'dr'), cr = r.vouchers.filter((v) => v[SIDE] === 'cr');
  if (r.vouchers[0]![1] !== 'Payment' || dr.length !== 1 || cr.length !== 1) return fail('TDS was deducted from this payment, and what it settles is more than one ledger: post it by hand in Books. Not posted');
  const who = tidy(e.partyName) || dr[0]![LEDGER]!;
  const done = await c.tdsJournal(`${who} ${said}`, split.tdsPaise, dayOf(e));
  if (done) return fail(`The TDS of ${inr(split.tdsPaise)} on ${who} is already in Books (${done}): post this payment by hand so it is not counted twice. Not posted`);
  const own = ledgerLike(c.books, /^tds payable|^tax deducted at source payable/, /duties|liabilit/i);
  const tax = own && own !== 'many' ? own : TDS_PAYABLE;
  const gross = rupees(paise(dr[0]![AMOUNT]!) + split.tdsPaise);
  return {
    ...r,
    ledgers: [...r.ledgers.filter((l) => l[0]!.toLowerCase() !== tax.name.toLowerCase()), [tax.name, tax.under, '0', 'dr', '', '', '']],
    vouchers: [
      ...r.vouchers.map((v) => (v === dr[0] ? v.map((cell, i) => (i === AMOUNT ? gross : cell)) : v)),
      cr[0]!.map((cell, i) => (i === LEDGER ? tax.name : i === AMOUNT ? rupees(split.tdsPaise) : cell)),
    ],
  };
}

/** Words that add nothing to what an account is called. */
const EMPTY = new Set(('paid pay payment sent spent given gave received for the a an of to from by on in at with and rs rupees inr amount amt cash upi gpay phonepe paytm neft imps rtgs bank online cheque today yesterday this last month monthly bill bills '
  + 'return hdfc sbi icici axis kotak canara indian iob boi pnb bob idbi federal kvb tmb cub indusind idfc ubi baroda savings current account payable outstanding accrued provision due expense expenses exp charge charges fee fees sir done we i my our is was that thats its these those are were jan january feb february mar march apr april may jun june jul july aug august sep sept september oct october nov november dec december').split(' '));
const VAGUE = new Set(['goods', 'charges', 'charge', 'fee', 'fees', 'house', 'shop', 'staff', 'customer', 'machine', 'refund', 'work', 'office', 'items', 'item', 'things', 'material', 'materials', 'home', 'owner', 'supplier', 'counter', 'collection', 'excess', 'extra', 'full', 'cash', 'collected', 'investment', 'cheque', 'card', 'swipe']);
const vagueOnly = (name: string) => { const ws = plain(name).trim().split(' '); return ws.every((w) => VAGUE.has(w)); };
/** The name leaves out a word the message says (a person's name aside), or is only a word like "Charges" or "Shop". */
function partOnly(name: string, text: string, who: string, client = ''): boolean {
  const ws = (s: string) => plain(s).split(' ').filter((w) => w && !/\d/.test(w));
  const has = ws(name);
  if (isStandardHead(name)) return false;
  if (has.every((w) => VAGUE.has(w))) return true;
  const known = new Set([...has, ...ws(who), ...ws(client)]);
  return ws(text).some((w) => w.length > 2 && !EMPTY.has(w) && !known.has(w));
}
const STANDARD = new Set([...Object.values(EXPENSE_HEAD_WORDS), ...Object.values(MORE_HEAD_WORDS)].map((h) => h.name.toLowerCase()).concat('courier charges', 'transport charges', 'labour charges', DEFAULT_EXPENSE.name.toLowerCase()));
const isStandardHead = (name: string) => STANDARD.has(name.toLowerCase());
const JUNK = /\b(against|towards|previous)\b|^(bill|bills|invoice|inv|vs|no|number|being|regarding)\b/i;
const PAST_BILL = / (against|towards) (the |his |her |their |your )?(previous |old |earlier |last |pending )?(bills?|invoices?) | (previous|old|earlier|pending) (bills?|invoices?) /;

/** The entry as a person explained it: the same reading as any message, of the words they wrote. */
function reread(e: BookEntry, words: string, c: RuleContext): { entry: BookEntry; meaning?: AccountingIntent; intent: CaptionIntent | null } {
  const intent = interpretCaption(words, [{ name: c.clientName, own: true }], c.accounts);
  const acct = intent?.acct;
  const party = tidy(e.partyName) || intent?.party || null;
  const kind = acct?.sure ? acct.kind : null;
  const direction = kind === 'receipt' || kind === 'sale' || kind === 'purchase_return' ? 'in' : kind === 'payment' || kind === 'purchase' || kind === 'sale_return' ? 'out' : e.direction;
  const trade = kind === 'sale' || kind === 'purchase' || kind === 'sale_return' || kind === 'purchase_return' ? kind : null;
  return {
    entry: {
      ...e, partyName: party, direction, caption: words, purpose: intent?.purpose ?? null,
      ...(trade && !e.bill ? { bill: { kind: trade, billNo: null, partyGstin: null, taxablePaise: null, cgstPaise: null, sgstPaise: null, igstPaise: null } } : {}),
    },
    ...(acct ? { meaning: acct } : {}), intent,
  };
}

/** A remark that only agrees ("checked", "ok verified") explains nothing: the message stands as it was read. */
const BANK_FEE = /^(bank|sms|atm|neft|imps|rtgs|account maintenance|min(imum)? balance)( alerts?| service)? (charges?|fees?)( paid)?[.\s]*$/i;
const NOD = /^((checked|check|ok|okay|verified|done|noted|seen|correct|confirmed|confirm|approved|yes|fine|good|right|by|me|all|it|is|and)[\s.,!]*)+$/i;
const SETTLES = / (against|towards|balance|previous|old|pending|due|dues|settlement|settled|bills?|invoices?) /;

/** The message said only "purchase", and the answer only what it was ("goods for sale", "raw material"): read together, that was bought. */
function boughtAnswer(c: RuleContext): RuleContext {
  const e = c.entry, words = tidy(c.clarified);
  if (!words || NOD.test(words) || e.direction !== 'out' || e.bill || buying(words)) return c;
  const why = (s: string | null | undefined) => purchasePurpose(tidy(s), e.amountPaise, `${c.sells} ${c.clientName}`);
  const first = why(tidy(e.caption) || tidy(e.narration));
  if (!first || !('unsaid' in first)) return c;
  const said = `purchased ${words.replace(/\b(for|to) (sales?|sell|selling)\b/gi, 'for resale')}`;
  const now = why(said);
  return now && !('unsaid' in now) ? { ...c, clarified: said } : c;
}

/** The rules, and after them the checks every voucher passes before it is posted. `usual`: the shared rules' own voucher. */
export async function applyAccountingRules(given: RuleContext, usual: AuditosRows): Promise<Ruled> {
  const c = boughtAnswer(given), e = c.entry;
  let r: Ruled | null = e.bill?.kind === 'sale' && e.source !== 'text' ? await assetInvoice(e, c, usual) : null;
  if (!r) {
    const out = e.direction === 'out' && !e.bill && !e.expenseBill && !e.toLedger && !e.loan && !e.transferId;
    const words = [c.clarified, e.caption, e.source === 'statement' ? null : e.narration].map(tidy).filter(Boolean);
    const tds = out ? words.map((w) => tdsSplit(w, e.amountPaise)).find(Boolean) ?? null : null;
    if (tds) {
      // What the money was for is in the other words: the figures and the deduction are taken out before they are read.
      const net = { ...e, amountPaise: tds.netPaise, caption: withoutTds(e.caption), purpose: withoutTds(e.purpose ?? null) };
      r = await withTds((await byWords({ ...c, clarified: withoutTds(c.clarified), entry: net }, true)) ?? c.build(net, c.meaning, false), tds, words.join(' '), e, c);
    } else r = await byWords(c, false);
  }
  return checked(await forSale(forPurpose(await newOrOwed(await onOwnHead(r ?? usual, c), c), c), c), c);
}

/** What the message says the purchase was for, in the client's own ledger of that kind when Books has one. */
function purposeLedger(c: RuleContext): Ledger | 'unsaid' | null {
  const e = c.entry, words = NOD.test(tidy(c.clarified)) ? '' : tidy(c.clarified);
  const said = words || tidy(e.caption) || (e.source === 'text' ? tidy(e.narration) : '');
  const p = purchasePurpose(said, e.amountPaise, `${c.sells} ${c.clientName}`);
  if (!p) return null;
  if ('goods' in p) return plainBuying(tidy(said)) !== tidy(said) ? c.books.get('purchases') ?? { name: 'Purchases', under: 'Purchase Accounts' } : null;
  if ('unsaid' in p) return 'unsaid';
  if ('asset' in p) {
    const mine = fixedLedgers(c), stem = stemOf(p.asset);
    return mine.find((l) => stemOf(l.name.toLowerCase()) === stem) ?? classLedgerFor(p.asset, mine) ?? { name: title(p.asset), under: 'Fixed Assets' };
  }
  const own = p.ledger.like ? ledgerLike(c.books, p.ledger.like, /expense/i) : null;
  return c.books.get(p.ledger.name.toLowerCase()) ?? (own && own !== 'many' ? own : { name: p.ledger.name, under: p.ledger.under });
}

/** A bill booked as goods that the message says was for the office, the staff or to keep; and a purchase of nobody knows what. */
function forPurpose(r: Ruled, c: RuleContext): Ruled {
  const to = purposeOf(r, c), e = c.entry;
  // Bought and paid for on the spot is a Purchase voucher whatever it was bought for; what it was for is its account.
  if (to.errors.length || to.hold || e.direction !== 'out' || e.bill || c.paysBill || to.vouchers[0]?.[1] !== 'Payment') return to;
  const words = NOD.test(tidy(c.clarified)) ? '' : tidy(c.clarified);
  if (buying(words || tidy(e.caption) || (e.source === 'text' ? tidy(e.narration) : ''))?.kind !== 'bought') return to;
  const dr = to.vouchers.filter((v) => v[SIDE] === 'dr').map((v) => to.ledgers.find((l) => l[0] === v[LEDGER])?.[1] ?? '');
  const own = (u: string) => isExpense(u) || /^(purchase accounts|duties & taxes)$/i.test(u) || c.fixedGroups.has(u.toLowerCase()) || /^fixed assets$/i.test(u);
  return dr.length && dr.every(own) ? { ...to, vouchers: to.vouchers.map((v) => v.map((x, i) => (i === 1 ? 'Purchase' : x))) } : to;
}
function purposeOf(r: Ruled, c: RuleContext): Ruled {
  const e = c.entry;
  if (r.errors.length || r.hold || e.direction !== 'out' || e.toLedger || e.bill?.asset || e.bill?.kind === 'purchase_return') return r;
  const goods = r.vouchers.filter((v) => v[SIDE] === 'dr' && /^purchase accounts$/i.test(r.ledgers.find((l) => l[0] === v[LEDGER])?.[1] ?? ''));
  const to = purposeLedger(c);
  // "vaanginom" alone: "bought", not the name of a cost.
  const said = (NOD.test(tidy(c.clarified)) ? '' : tidy(c.clarified)) || tidy(e.caption) || (e.source === 'text' ? tidy(e.narration) : '');
  if (goods.length !== 1 && !(to === 'unsaid' && plainBuying(said) !== said)) return r;
  // A typed "purchase of 1000" whose bank is known: the money has left that bank, so it is booked as Purchases, not asked.
  if (to === 'unsaid') return e.bill || e.expenseBill || c.paysBill || (e.source === 'text' && !!e.accountId && goods.length === 1) || answered(c, 'LEDGER_UNCLEAR') ? r
    : fail('The message says only "purchase", not what was bought or why: write it in the remarks, for example "goods for sale", "raw material", "office stationery" or "laptop for office". Not posted', 'LEDGER_UNCLEAR');
  return to ? moved(r, goods[0]![LEDGER]!, [{ ...to, paise: paise(goods[0]![AMOUNT]!) }]) : r;
}

const SERVICE_SALES: Ledger = { name: 'Service Sales', under: 'Sales Accounts' };
/**
 * Money received for a sale made there and then: Dr the bank or cash / Cr Sales, as a Sales voucher, unless Books already
 * shows that customer owing (an invoice); then it settles that, and the sale is not counted twice. Work done is a sale
 * of services, never an expense of the same word.
 */
async function forSale(r: Ruled, c: RuleContext): Promise<Ruled> {
  const e = c.entry;
  if (r.errors.length || r.hold || e.direction !== 'in' || e.againstBill || e.loan || e.cashBook || (e.payFor && e.payFor !== 'customer')) return r;
  const words = NOD.test(tidy(c.clarified)) ? '' : tidy(c.clarified);
  const asSaid = words || tidy(e.caption) || (e.source === 'text' ? tidy(e.narration) : '');
  const said = inEnglish(asSaid).startsWith('sold ') ? inEnglish(asSaid) : asSaid;
  const typedSale = e.bill?.kind === 'sale' && e.source === 'text' && saleMeaning(said, () => true)?.kind === 'service';
  const what = typedSale ? 'service' : soldNow(e.bill ? plain(said).replace(/ (invoices?|bills?) /g, ' ') : said);
  const cr = r.vouchers.filter((v) => v[SIDE] === 'cr' && !/^duties & taxes$/i.test(r.ledgers.find((l) => l[0] === v[LEDGER])?.[1] ?? '') && v[LEDGER] !== 'Round Off');
  if (!what || cr.length !== 1) return r;
  const name = cr[0]![LEDGER]!, under = r.ledgers.find((l) => l[0] === name)?.[1] ?? '';
  const income = /^sales accounts$|income/i.test(under);
  // A machine or a vehicle sold may be the business's own: it is not the day's sales.
  if (what === 'goods' && !/^sales accounts$/i.test(under) && namesKept(said)) return r;
  const mine = ledgerLike(c.books, /^services? (sales|income|charges?( received)?|receipts?|revenue)$/, /^sales accounts$|income/i);
  const to = what === 'service' ? (mine && mine !== 'many' ? mine : SERVICE_SALES) : c.books.get('sales') ?? { name: 'Sales', under: 'Sales Accounts' };
  if (e.bill) return e.bill.kind === 'sale' && what === 'service' && /^sales accounts$/i.test(under) ? moved(r, name, [{ ...to, paise: paise(cr[0]![AMOUNT]!) }]) : r;
  if (r.vouchers[0]?.[1] !== 'Receipt' || !(income || /^sundry debtors$/i.test(under) || (what === 'service' && isExpense(under)) || (buying(said)?.kind === 'sold' && /^purchase accounts$/i.test(under)))) return r;
  const who = tidy(e.partyName);
  const theirs = who ? [...c.books.values()].filter((l) => /^sundry debtors$/i.test(l.under) && sameName(l.name, who) === 'same') : [];
  if (theirs.length === 1 && (await c.openBalance(theirs[0]!.name)) > 0) return name === theirs[0]!.name ? r : moved(r, name, [{ ...theirs[0]!, paise: e.amountPaise }]);
  const now = income && what === 'goods' && /^sales accounts$/i.test(under) ? r : moved(r, name, [{ ...to, paise: e.amountPaise }]);
  return { ...now, vouchers: now.vouchers.map((v) => v.map((x, i) => (i === 1 ? 'Sales' : x))) };
}

/** Goods bought: a Purchase voucher, unless Books already owes the supplier for them; then the payment settles that. */
async function newOrOwed(r: Ruled, c: RuleContext): Promise<Ruled> {
  const e = c.entry, drOf = () => r.vouchers.filter((v) => v[SIDE] === 'dr');
  let dr = drOf();
  if (r.errors.length || r.hold || !/^(Payment|Journal)$/.test(r.vouchers[0]?.[1] ?? '') || e.bill || e.loan || (r.vouchers[0]![1] === 'Journal' && !e.expenseBill)) return r;
  const under = (n: string) => r.ledgers.find((l) => l[0] === n)?.[1] ?? '';
  const words = NOD.test(tidy(c.clarified)) ? '' : tidy(c.clarified);
  const bought = saysBought(words || tidy(e.caption) || (e.source === 'text' ? tidy(e.narration) : ''));
  if (e.expenseBill) {
    // The supplier's bill does not print the client's name, so it was read as an expense; the message says goods were
    // bought. A head it plainly names (stationery, diesel) stays that expense.
    const cost = dr.filter((v) => isExpense(under(v[LEDGER]!)));
    if (!bought || cost.length !== 1 || (isStandardHead(cost[0]![LEDGER]!) && cost[0]![LEDGER] !== DEFAULT_EXPENSE.name)) return r;
    const to = moved(r, cost[0]![LEDGER]!, [{ ...(c.books.get('purchases') ?? { name: 'Purchases', under: 'Purchase Accounts' }), paise: paise(cost[0]![AMOUNT]!) }]);
    return { ...to, vouchers: to.vouchers.map((v) => v.map((x, i) => (i === 1 ? 'Purchase' : x))) };
  }
  // "Purchase amt": no more is said, but it is said to be a purchase, so it does not wait in Suspense.
  const named = !tidy(e.partyName) && namesPurchase(words || tidy(e.caption) || (e.source === 'text' ? tidy(e.narration) : ''));
  if ((bought || named) && !c.paysBill && dr.length === 1 && dr[0]![LEDGER] === UNKNOWN_PARTY) r = moved(r, UNKNOWN_PARTY, [{ ...(c.books.get('purchases') ?? { name: 'Purchases', under: 'Purchase Accounts' }), paise: paise(dr[0]![AMOUNT]!) }]);
  dr = drOf();
  if (bought && !c.paysBill && dr.length === 1 && tidy(e.partyName)) {
    const name = dr[0]![LEDGER]!, amount = paise(dr[0]![AMOUNT]!);
    const theirs = [...c.books.values()].filter((l) => /^sundry creditors$/i.test(l.under) && sameName(l.name, e.partyName!) === 'same');
    const owes = theirs.length === 1 && (await c.openBalance(theirs[0]!.name)) < 0;
    if (/^purchase accounts$/i.test(under(name)) && owes) return moved(r, name, [{ ...theirs[0]!, paise: amount }]);
    // ("Purchase paid to Kovai Steels" says a supplier was paid: it stays on their account until their bill comes.)
    if (/^sundry creditors$/i.test(under(name)) && !/ (paid|pay|payment|sent|transferred|given) (.* )?to /.test(plain(words, words ? null : e.caption, words || e.caption ? null : e.narration)) && !owes && (await c.openBalance(name)) >= 0) {
      const to = moved(r, name, [{ ...(c.books.get('purchases') ?? { name: 'Purchases', under: 'Purchase Accounts' }), paise: amount }]);
      const note = noteOf(to);
      return asPurchaseVouchers(plain(note).includes(plain(name)) ? to : { ...to, vouchers: to.vouchers.map((v) => v.map((x, i) => (i === 7 ? [note, `bought from ${name}`].filter(Boolean).join(' · ') : x))) });
    }
  }
  return asPurchaseVouchers(r);
}

/**
 * A bill's cost on the client's own ledger for it, and a supplier's credit note on the ledger its bill was booked to:
 * a note against an expense reduces that expense, and only goods sent back are Purchase Returns.
 */
async function onOwnHead(r: Ruled, c: RuleContext): Promise<Ruled> {
  const e = c.entry;
  if (r.errors.length || !r.vouchers.length || r.hold || e.toLedger || e.loan || e.bill?.asset) return r;
  const line = (side: 'dr' | 'cr', is: (name: string, under: string) => boolean) =>
    r.vouchers.find((v) => v[SIDE] === side && is(v[LEDGER]!, r.ledgers.find((l) => l[0] === v[LEDGER])?.[1] ?? c.books.get(v[LEDGER]!.toLowerCase())?.under ?? ''));
  if (e.bill?.kind === 'purchase_return') {
    const goods = line('cr', (_, under) => /^purchase accounts$/i.test(under));
    const head = goods && e.bill.originalBillNo ? await c.billHead(tidy(e.partyName), e.bill.originalBillNo) : null;
    return goods && head && isExpense(head.under) ? moved(r, goods[LEDGER]!, [{ ...head, paise: paise(goods[AMOUNT]!) }]) : r;
  }
  const said = tidy((e.narration ?? '').replace(/ · from .*$/, ''));
  if (e.bill && e.bill.kind !== 'purchase') return r;
  if (!e.bill && !e.expenseBill) return r;
  const cost = e.bill ? line('dr', (_, under) => /^purchase accounts$/i.test(under)) : line('dr', (n) => n === DEFAULT_EXPENSE.name);
  const head = cost ? ownHead(`${said} ${e.caption ?? ''}`, c.books.values(), { sells: c.sells, purchase: !!e.bill }) : null;
  return cost && head ? moved(r, cost[LEDGER]!, [{ name: head.name, under: head.under, paise: paise(cost[AMOUNT]!) }]) : r;
}

const panOf = (g: string) => g.slice(2, 12);
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;
const PARTY_GROUP = /^sundry (debtors|creditors)$/i;

async function checked(r: Ruled, c: RuleContext): Promise<Ruled> {
  if (r.errors.length || !r.vouchers.length) return r;
  const e = c.entry;
  // A ledger new to Books that is a known party's full name with more words ("Arun Stores Anuppi"): the party, misread, or another?
  if (e.source === 'text') {
    for (const [name, under] of r.ledgers) {
      if (c.books.has(name!.toLowerCase()) || /^(bank accounts|cash-in-hand|duties & taxes|fixed assets)$/i.test(under!)) continue;
      const mine = nameWords(name!);
      const near = [...c.books.values()].filter((l) => {
        const full = nameWords(l.name);
        return PARTY_GROUP.test(l.under) && full.length >= 2 && mine.length > full.length && full.every((w, i) => mine[i] === w);
      });
      // A person has corrected the name to one of them: the money is theirs, whatever more the message says.
      const told = c.reviewed ? near.find((l) => l.name.toLowerCase() === tidy(e.partyName).toLowerCase()) : undefined;
      if (told) return moved(r, name!, [{ name: told.name, under: told.under, paise: e.amountPaise }]);
      // Someone else, then; but a name alone does not say what the money was for, so it is no income or expense.
      if (near.length && answered(c, 'PARTY_UNCLEAR')) {
        if (!isExpense(under!) && !/income/i.test(under!)) continue;
        return moved(r, name!, [{ name: UNKNOWN_PARTY, under: c.books.get(UNKNOWN_PARTY.toLowerCase())?.under ?? LIABILITIES, paise: e.amountPaise }]);
      }
      // The same words do not say which way the money went either: asked together, so a receipt is never booked as a payment.
      const unsaid = parseTextEntry(tidy(e.narration ?? e.caption), new Date(e.txnAt)).flags.includes('DIRECTION_GUESSED');
      if (near.length && unsaid) return fail(`"${name}" may be ${near.slice(0, 3).map((l) => `"${l.name}"`).join(' or ')}, and the message does not say whether the money was received or paid: correct the name if it is, and choose Received or Paid. Not posted`, 'PARTY_UNCLEAR DIRECTION_GUESSED');
      if (near.length) return fail(`"${name}" may be ${near.slice(0, 3).map((l) => `"${l.name}"`).join(' or ')}, already in Books: correct the name if it is, or approve if it is someone else. Not posted`, 'PARTY_UNCLEAR');
    }
  }
  // Another business's GSTIN under this party's name. The same PAN in another state is one business, registered twice.
  if (!answered(c, 'GSTIN_CONFLICT')) {
    for (const l of r.ledgers) {
      const printed = (l[4] ?? '').trim().toUpperCase(), has = (c.gstinOf(l[0]!) ?? '').trim().toUpperCase();
      if (GSTIN.test(printed) && GSTIN.test(has) && panOf(printed) !== panOf(has)) {
        return fail(`The invoice prints GSTIN ${printed}, but ${l[0]} has ${has} in Books: two different businesses. Correct the party, or approve if it is right. Not posted`, 'GSTIN_CONFLICT');
      }
    }
  }
  // Capital the size of the bank's opening balance, around the day that balance starts: the same money told twice?
  if (e.direction === 'in' && e.source === 'text' && !c.onStatement && !answered(c, 'OPENING_OR_CAPITAL')) {
    const capital = r.vouchers.some((v) => v[SIDE] === 'cr' && /^capital account$/i.test(r.ledgers.find((l) => l[0] === v[LEDGER])?.[1] ?? ''));
    const into = r.vouchers.find((v) => v[SIDE] === 'dr')?.[LEDGER]?.toLowerCase();
    const open = capital ? c.openings.find((o) => o.ledger.toLowerCase() === into && o.paise === e.amountPaise && (!o.date || Math.abs(Date.parse(o.date) - Date.parse(dayOf(e))) <= 7 * 86_400_000)) : null;
    if (open) return fail(`${inr(open.paise)} is also the opening balance of ${open.ledger}: if this capital is that balance, it would be counted twice. Reject it if so, or approve if it is separate money. Not posted`, 'OPENING_OR_CAPITAL');
  }
  return r;
}

async function byWords(c: RuleContext, tdsKnown: boolean): Promise<Ruled | null> {
  let e = c.entry, meaning = c.meaning;
  // "Need to pay 120 to Ram Traders" when that same 120 is still pending: told twice, or more? Not guessed.
  // Another amount is new money and is added to what is pending.
  if (meaning?.owed && !answered(c, 'ALREADY_OWED')) {
    const who = tidy(e.partyName) || (meaning.journal?.cr.party === undefined ? meaning.journal?.cr.name ?? '' : '');
    const theirs = who ? [...c.books.values()].filter((l) => sameName(l.name, who) === 'same') : [];
    for (const l of theirs) {
      const open = (await c.openBalance(l.name)) * (meaning.owed === 'payable' ? -1 : 1);
      const same = open === e.amountPaise || (open > e.amountPaise && await c.hasEntryOf(l.name, meaning.owed === 'payable' ? 'cr' : 'dr', e.amountPaise));
      if (same) return fail(`${l.name} already has ${inr(open)} pending in Books: reject this if it is the same money, or approve it if it is a new amount. Not posted`, 'ALREADY_OWED');
    }
  }
  // A cash book line posts as the book says; only an asset sold through it is never sales.
  if (e.cashBook && e.direction === 'in' && !e.againstBill && !e.toLedger) return disposal(plain(c.clarified, e.caption, e.narration), e, c);
  // Goods used up or the cost of what was sold: from stock to cost, no money moves.
  const said = (NOD.test(tidy(c.clarified)) ? '' : tidy(c.clarified)) || tidy(e.narration);
  const used = (e.source === 'text' || e.source === 'manual') && !e.bill ? goodsUsed(said) : null;
  if (used) {
    const mine = ledgerLike(c.books, used.like!, /direct expenses/i);
    const to = mine && mine !== 'many' ? mine : { name: used.name, under: used.under };
    return voucher(e, 'Journal', [{ ...to, side: 'dr', paise: e.amountPaise }, { ...(c.books.get('purchases') ?? { name: 'Purchases', under: 'Purchase Accounts' }), side: 'cr', paise: e.amountPaise }], said);
  }
  const sale = e.source === 'text' && !e.bill ? saleMeaning(said, (n) => c.books.get(n.toLowerCase())?.under === 'Sundry Debtors') : null;
  if (sale?.kind === 'order' || sale?.kind === 'quotation')
    return fail(`This is ${sale.kind === 'order' ? 'an order' : 'a quotation'}, not a sale yet: nothing is posted until the goods or the work are delivered. Reject it, or write in the remarks what was delivered. Not posted`);
  if (sale?.kind === 'discount' && e.transferId) {
    const who = tidy(e.partyName) || sale.party;
    if (!who) return fail('The message does not name the customer the discount was given to: add the name. Not posted', 'PARTY_MISSING');
    const mine = ledgerLike(c.books, /^discounts? (allowed|given)$/, /expense/i);
    return voucher(e, 'Journal', [{ ...(mine && mine !== 'many' ? mine : { name: 'Discount Allowed', under: EXPENSES }), side: 'dr', paise: e.amountPaise }, { ...(c.books.get(who.toLowerCase()) ?? { name: who, under: 'Sundry Debtors' }), side: 'cr', paise: e.amountPaise }], said);
  }
  if (e.expenseBill || e.cashBook || e.loan || e.transferId || (e.bill && e.source !== 'text')) return null;
  const doubted = c.flags.some((f) => DOUBTS[f]);
  const words = NOD.test(tidy(c.clarified)) ? '' : tidy(c.clarified);
  // Money that names an invoice settles its party, whatever else the words tell about what was sold.
  if (words && !e.toLedger && !e.againstBill) {
    const named = c.books.get(words.toLowerCase());
    if (named) return c.build({ ...e, toLedger: named }, undefined, false);
    // The bank's own charge, said in a remark: "bank" is part of the account's name there, not where the money was paid from.
    if (e.direction === 'out' && !e.bill && BANK_FEE.test(words)) return c.build({ ...e, toLedger: c.books.get('bank charges') ?? { name: 'Bank Charges', under: EXPENSES } }, undefined, false);
    const read = reread(e, words, c);
    // A short remark that says nothing about the money ("checked") leaves the message as it was read.
    const says = !!read.intent && (!!read.meaning?.sure || !!read.meaning?.ledger || !!read.intent.purpose || !!read.intent.head || (!!read.intent.party && [...c.books.values()].some((l) => sameName(l.name, read.intent!.party!) === 'same')));
    if (says) ({ entry: e, meaning } = { entry: read.entry, meaning: read.meaning });
  }
  const own = words || tidy(e.caption) || (e.source === 'statement' ? '' : tidy(e.narration));
  const text = plain(own);
  const split = instalmentSplit(`${words} ${e.caption ?? ''} ${e.narration ?? ''}`, e.amountPaise);

  const rcm = await gstPayment(plain(own, e.narration), e, c);
  if (rcm) return rcm;
  // The words together with the way the money moved, as its photo or the bank shows it (a typed message has only words).
  if (own && e.source !== 'text' && e.source !== 'manual' && !e.bill && !e.toLedger && !e.againstBill && !e.payFor && !split) {
    const d = byDirection(text, e.direction, tidy(e.partyName), (n) => c.books.get(n.toLowerCase()));
    if (d && 'ledger' in d) return c.build({ ...e, toLedger: d.ledger }, undefined, false);
    if (d && 'meaning' in d) return finish(c.build(e, d.meaning, true), e, c, text);
    if (d && 'ask' in d && !answered(c, d.flag)) return fail(d.ask, d.flag);
  }
  if (!e.toLedger) {
    if (split && e.direction === 'out' && !e.bill) {
      if (!tidy(e.partyName)) return fail('The message does not name the lender of this instalment: add the name. Not posted');
      return c.build({ ...e, loan: { kind: 'emi', lender: tidy(e.partyName), ...split } }, undefined, false);
    }
    if (e.direction === 'out' && !e.bill && e.source !== 'statement' && / (emis?|instal?lments?) /.test(text)) return fail('A loan instalment is part repayment and part interest: write the principal and the interest in the remarks, for example "principal 23000 interest 3000". Not posted');
    // A person's own words that say what was bought clear the doubt the first reading had.
    const told = words && e.direction === 'out' && !e.bill ? purposeLedger(c) : null;
    if (doubted && meaning?.hold?.length && !(told && told !== 'unsaid') && (e.source === 'text' || !e.bill)) return fail('The message does not say clearly what this was for: write it in the remarks (for a loan instalment, the principal and the interest). Not posted');
    // Money received against an invoice settles its customer: the sale itself is on the invoice.
    const sold = e.againstBill ? null : await disposal(text, e, c);
    if (sold) return sold;
  }
  if (e.bill) return finish(c.build(e, meaning, SETTLES.test(text)), e, c);

  // Interest on a loan is the cost (or income) of the period: it never reduces the loan itself.
  if (!e.toLedger && !split && / interest /.test(text) && / loan /.test(text) && !/ (principal|emis?|instal?lments?|repaid|repayment) /.test(text) && meaning?.kind !== 'journal') {
    const out = e.direction === 'out';
    const own3 = ledgerLike(c.books, out ? /^interest (paid )?on (term |bank )?loans?$|^loan interest$/ : /^interest (received|income)$/, out ? /expense/i : /income/i);
    return c.build({ ...e, toLedger: own3 && own3 !== 'many' ? own3 : out ? { name: 'Interest on Loan', under: EXPENSES } : { name: 'Interest Received', under: INCOMES } }, undefined, false);
  }
  // Salary paid ahead is money the employee owes back, not a supplier's account and not the month's cost: payroll recovers it.
  if (!e.toLedger && e.direction === 'out' && !e.bill && / (salar(y|ies)|wages?|staff) advances? | advance (for |of |against |towards )?(the )?(salar(y|ies)|wages?) | advance to (\S+ ){1,2}(salar(y|ies)|wages?) | advance to (the |our )?(staff|employee|worker) /.test(text)) {
    const to = ledgerLike(c.books, /^(salary|staff|wages?|employee) advances?( a\/?c)?$|^advance (to staff|salary)$/, /asset|advance/i);
    return c.build({ ...e, toLedger: to && to !== 'many' ? to : { name: 'Salary Advance', under: ASSETS } }, undefined, false);
  }
  // Rent paid ahead to the owner of the place is money to come back, not a month's rent.
  if (!e.toLedger && e.direction === 'out' && !e.bill && / rent(al)? advance | advance (for |of |against |towards )?(the )?rent /.test(text)) {
    const to = ledgerLike(c.books, /^rent(al)? (advance|deposit)|^(security|rent) deposits?$|^advance (for )?rent/, /asset|deposit|advance/i);
    return c.build({ ...e, toLedger: to && to !== 'many' ? to : { name: 'Rent Advance', under: ASSETS } }, undefined, false);
  }
  // A credit or debit note moves no cash or bank: it is a return or a rate change, with the GST of its bill.
  if (!e.toLedger && !e.bill && e.source === 'text' && / (credit|debit) notes? /.test(text) && !/ (paid|received|refund(ed)?) /.test(text))
    return fail('A credit or debit note moves no money: it changes a sale or a purchase, with its GST. Send the note itself, or enter it in Books as a credit or debit note. Not posted');
  // Paid after deducting TDS: the expense is the full bill and the tax is owed to the government. Not worked out from the payment alone.
  if (!tdsKnown && !e.toLedger && e.direction === 'out' && AFTER_TDS.test(plain(own, e.narration)))
    return fail('TDS was deducted from this payment: the bill is the amount paid plus the TDS, and the TDS is owed to the government. Write both in the remarks, for example "bill 10000 tds 1000". Not posted');
  // Paying for what was bought before settles the supplier; buying not done yet, or goods sent back, is no payment for goods.
  const deal = e.direction === 'out' && !e.toLedger && !e.bill && !e.againstBill ? buying(own) : null;
  if (deal?.kind === 'plan') return fail('The message only says something will be bought: nothing is posted until it is. Reject it, or write in the remarks what was paid for. Not posted', 'LEDGER_UNCLEAR');
  if (deal?.kind === 'returned' && !answered(c, 'CAPTION_PURPOSE_MISMATCH')) return fail('The message says goods were returned to the supplier, but the money went out: write in the remarks what was paid for. Not posted', 'CAPTION_PURPOSE_MISMATCH');
  if (tidy(e.partyName) && (deal?.kind === 'settles' || (deal?.kind === 'bought' && c.paysBill && plainBuying(own) !== own))) return c.build(e, { kind: 'payment', sure: true, payFor: 'supplier', needsParty: true }, true);
  // Bought for the staff, the office or to keep: the words say so, so it is not goods (see purchasePurpose).
  if (!e.toLedger && !e.againstBill && !e.payFor && !e.bill && e.direction === 'out' && !c.paysBill) {
    const to = purposeLedger(c);
    if (to && to !== 'unsaid') return c.build({ ...e, toLedger: to }, undefined, false);
  }
  // Something bought for the business to keep is an asset, not this month's expense.
  if (!e.toLedger && e.direction === 'out' && / (purchased?|bought) /.test(text) && / (for (the |our )?(office|factory|shop|own use|business use)|fixed assets?) /.test(text)) {
    const thing = ASSET_WORDS.exec(text)?.[0];
    if (thing) {
      const assets = [...c.books.values()].filter((l) => /^fixed assets$/i.test(l.under) && l.name.toLowerCase() === thing);
      return c.build({ ...e, toLedger: assets[0] ?? { name: title(thing), under: 'Fixed Assets' } }, undefined, false);
    }
  }

  // The same said as a whole message ("laptop purchase"), unless it is what the client trades in: then it is goods.
  if (!e.toLedger && !e.againstBill && e.direction === 'out' && e.source !== 'bill') {
    const thing = boughtToKeep(own, e.amountPaise);
    const trades = plain(c.sells, c.clientName).split(' ').map(stemOf);
    if (thing && thing.split(' ').some((w) => trades.includes(stemOf(w)))) return c.build({ ...e, toLedger: c.books.get('purchases') ?? { name: 'Purchases', under: 'Purchase Accounts' } }, undefined, false);
    if (thing) {
      const mine = fixedLedgers(c), stem = stemOf(thing);
      const to = mine.find((l) => stemOf(l.name.toLowerCase()) === stem) ?? classLedgerFor(thing, mine) ?? { name: title(thing), under: 'Fixed Assets' };
      return c.build({ ...e, toLedger: to }, undefined, false);
    }
  }

  // Everyday wordings whose account is plain once the direction is known ("interest", "gst payment", "old balance").
  if (!e.toLedger && !e.againstBill && !e.payFor && !e.loan && !split && e.source !== 'bill' && !meaning?.ledger && !meaning?.payFor && !meaning?.contra && !meaning?.journal && !meaning?.hold?.length) {
    const said = saidHead(own, e.direction, e.partyName);
    if (said && 'ledger' in said) {
      const mine = said.ledger.like ? ledgerLike(c.books, said.ledger.like, new RegExp(`^${said.ledger.under.replace(/s$/, '')}s?$`, 'i')) : null;
      const to = c.books.get(said.ledger.name.toLowerCase()) ?? (mine && mine !== 'many' ? mine : { name: said.ledger.name, under: said.ledger.under });
      return finish(c.build({ ...e, toLedger: to }, undefined, false), { ...e, toLedger: to }, c, text);
    }
    if (said && 'meaning' in said) return finish(c.build(e, said.meaning, true), e, c, text);
    if (said && e.source !== 'text') return finish(c.build({ ...e, caption: null, purpose: null, narration: null }, undefined, false), e, c, '');
    // A cost named among other words ("lawyer consultation", "shop insurance renewal"). The words of a name are not read as one.
    const who = tidy(e.partyName);
    const isName = !!who && (c.books.has(who.toLowerCase()) || new RegExp(` (to|from) ${plain(who).trim()} `).test(text));
    const cost = !said && e.direction === 'out' ? costSaid(inEnglish(own).replace(/ (kuduthen|potten|pannen|kattinen|anupinen)(?![a-z])/g, ' '), isName ? who : null) : null;
    if (cost) {
      const mine = ledgerLike(c.books, cost.like, new RegExp(`^${cost.under.replace(/s$/, '')}s?$`, 'i'));
      const to = c.books.get(cost.name.toLowerCase()) ?? (mine && mine !== 'many' ? mine : { name: cost.name, under: cost.under });
      return finish(c.build({ ...e, toLedger: to }, undefined, false), { ...e, toLedger: to }, c, text);
    }
    // Goods paid for to a named business settle its account: "goods" is not an account of its own.
    if (!said && isName && e.direction === 'out' && / (for (the )?(goods|materials?|stock|items|purchases?)|bills?( payment)?) $/.test(text)) return finish(c.build(e, { kind: 'payment', sure: true, payFor: 'supplier', needsParty: true }, true), e, c, text);
  }

  // An expense paid ahead is an asset until its month; using it up is a journal, never money paid again.
  const prepaid = e.toLedger ? null : prepaidOf(text);
  if (prepaid) {
    const own2 = ledgerLike(c.books, new RegExp(`^prepaid ${prepaid.toLowerCase()}|^${prepaid.toLowerCase()} prepaid`), /asset/i);
    if (own2 === 'many') return fail(`Books has more than one prepaid ledger for ${prepaid}: post it by hand. Not posted`);
    const asset: Ledger = own2 ?? { name: `Prepaid ${prepaid}`, under: ASSETS };
    if (/ (from|out of) (the )?prepaid | prepaid .*(adjusted|expired|charged|written off|used) /.test(text)) {
      const left = Math.max(await c.openBalance(asset.name), 0);
      if (left < e.amountPaise) return fail(`${asset.name} has ${inr(left)} left in Books, less than ${inr(e.amountPaise)}. Not posted`);
      const head = headFromCaption(prepaid, 'out') ?? { name: prepaid, under: EXPENSES };
      return voucher(e, 'Journal', [{ ...(c.books.get(head.name.toLowerCase()) ?? head), side: 'dr', paise: e.amountPaise }, { ...asset, side: 'cr', paise: e.amountPaise }], own);
    }
    if (e.direction === 'out') return c.build({ ...e, toLedger: asset }, undefined, false);
  }
  if (!e.toLedger && meaning?.kind !== 'journal' && meaning?.kind !== 'contra') {
    const to = (await accruedReceived(text, e, c)) ?? (await depositLedger(text, e, c));
    if (to) return 'error' in to ? fail(to.error) : c.build({ ...e, toLedger: to.to }, undefined, false);
  }
  // "against bill VS/201": the party's account, unless the words also name the expense.
  const ref = billReference(own);
  // A customer already in Books pays a bill: what was sold (a villa, a kitchen) is on that bill, not new income.
  const debtorPays = e.direction === 'in' && /^sundry debtors$/i.test(c.books.get(tidy(e.partyName).toLowerCase())?.under ?? '') && / (bills?|invoices?) /.test(text);
  if ((ref || debtorPays || PAST_BILL.test(text)) && !e.toLedger && !e.payFor && !meaning?.ledger && meaning?.kind !== 'journal') {
    const purpose = plain(e.purpose ?? e.caption).replace(/ (against|towards|bills?|invoices?|inv|no|number|for|the) /g, ' ');
    const head = headFromCaption(purpose, e.direction);
    const standard = !!head && c.books.has(head.name.toLowerCase()) && isExpense(c.books.get(head.name.toLowerCase())!.under);
    if (!standard) {
      if (!tidy(e.partyName)) return fail(`The message pays ${ref ? `bill ${ref}` : 'an earlier bill'} but does not name the party: add the name. Not posted`);
      meaning = { kind: e.direction === 'in' ? 'receipt' : 'payment', sure: true, payFor: e.direction === 'in' ? 'customer' : 'supplier', needsParty: true };
    }
  }
  return finish(c.build(e, meaning, SETTLES.test(text)), e, c, text);
}

/** Words for the money itself, never what it was for. */
const MONEY = new Set(['money', 'fund', 'funds', 'payment', 'payments', 'transfer']);
async function finish(r: AuditosRows, e: BookEntry, c: RuleContext, text = ''): Promise<Ruled> {
  if (r.errors.length || !r.vouchers.length) return r;
  const fresh = (n: string) => !c.books.has(n.toLowerCase());
  const who = tidy(e.partyName);
  // A party new to Books whose name is part of one already there: the same one, or another? Not guessed.
  if (e.source === 'text' && who && fresh(who) && !answered(c, 'PARTY_UNCLEAR') && r.vouchers.some((v) => v[LEDGER]!.toLowerCase() === who.toLowerCase())) {
    const near = [...c.books.values()].filter((l) => /^sundry (debtors|creditors)$/i.test(l.under) && sameName(l.name, who) === 'maybe');
    if (near.length) return fail(`"${who}" may be ${near.slice(0, 3).map((l) => `"${l.name}"`).join(' or ')}, or someone else: write the full name as it is in Books, or approve if it is someone else. Not posted`, 'PARTY_UNCLEAR');
  }
  if (e.bill) return r;
  const other = r.vouchers.find((v) => v[SIDE] === (e.direction === 'out' ? 'dr' : 'cr'))!;
  const name = other[LEDGER]!, under = r.ledgers.find((l) => l[0] === name)?.[1] ?? '';
  // The owner's own money put in, and the day's takings: said whole, but no account is called so.
  if (e.direction === 'in' && fresh(name) && / (from|by) (the |our )?(owner|proprietor|md|boss) $/.test(text)) {
    const mine = ledgerLike(c.books, /capital/, /^capital account$/i);
    return moved(r, name, [{ ...(mine && mine !== 'many' ? mine : { name: 'Capital A/c', under: 'Capital Account' }), paise: e.amountPaise }]);
  }
  if (e.direction === 'in' && fresh(name) && / (counter|shop|daily|day|today|gpay|upi|cash|qr) (sales? )?(collections?|takings?) | (card|swipe|counter|shop|gpay|upi|qr|today|cash)( \w+)? sales? $/.test(text)) return moved(r, name, [{ ...(c.books.get('sales') ?? { name: 'Sales', under: 'Sales Accounts' }), paise: e.amountPaise }]);
  // "Received money from Arun Stores": money is not an account. It is on the account of who paid it.
  if (fresh(name) && who && !e.toLedger && plain(name).trim().split(' ').every((w) => MONEY.has(w))) {
    const group = e.direction === 'in' ? 'Sundry Debtors' : 'Sundry Creditors';
    const known = c.books.get(who.toLowerCase());
    return moved(r, name, [{ ...(known && PARTY_GROUP.test(known.under) ? known : { name: who, under: group }), paise: e.amountPaise }]);
  }
  // "print amt": a word that is no known account and an amount do not say what was paid for. Asked, never made an expense.
  if (e.direction === 'out' && fresh(name) && !e.toLedger && isExpense(under) && !isStandardHead(name) && !answered(c, 'LEDGER_UNCLEAR') && / (amt|amount) $/.test(text)
    && plain(name).trim().split(' ').length === 1 && text.trim().split(' ').length === 2) return fail(`"${text.trim()}" does not say what this was paid for: write it in the remarks. Not posted`, 'LEDGER_UNCLEAR');
  // Income never lands on an expense ledger of the same word (rent received / rent paid).
  const earnedKind = / (rent|commission|interest) /.exec(plain(name))?.[1] ?? / (rent) $/.exec(text)?.[1];
  if (e.direction === 'in' && isExpense(under) && earnedKind && !/ (refund|refunded|returned|return|back|excess) /.test(text)) {
    const kind = title(earnedKind);
    const mine = ledgerLike(c.books, new RegExp(`^${kind.toLowerCase()}(al)? (received|income|earned)`), /income/i);
    return moved(r, name, [{ ...(mine && mine !== 'many' ? mine : { name: `${kind} Received`, under: INCOMES }), paise: e.amountPaise }]);
  }
  // "parking income": earned, whatever the word costs when it is paid.
  const earned = e.direction === 'in' && (isExpense(under) || fresh(name)) ? / (\w+) income /.exec(text)?.[1] : null;
  if (earned && !EMPTY.has(earned)) {
    const own2 = c.books.get(`${earned} income`);
    return moved(r, name, [{ ...(own2 ?? { name: `${title(earned)} Income`, under: INCOMES }), paise: e.amountPaise }]);
  }
  if (e.direction === 'in' && fresh(name) && / (scrap|old (news ?papers?|papers?|cartons?|iron|items?|boxes)|waste paper) /.test(text)) {
    const mine = ledgerLike(c.books, /scrap/, /income|sales/i);
    return moved(r, name, [{ ...(mine && mine !== 'many' ? mine : { name: 'Scrap Sales', under: INCOMES }), paise: e.amountPaise }]);
  }
  // A person has checked the message and named a customer or supplier already in Books, and no other purpose is said: it is on that account.
  const theirs = c.reviewed && who ? c.books.get(who.toLowerCase()) : undefined;
  if (name === DEFAULT_EXPENSE.name && e.source === 'text' && theirs && PARTY_GROUP.test(theirs.under)) {
    return moved(r, name, [{ name: theirs.name, under: theirs.under, paise: e.amountPaise }]);
  }
  // Nobody said what it was for: it waits in Suspense, where it is seen, not in an expense.
  if (name === DEFAULT_EXPENSE.name && e.source !== 'bill' && !/ (sundry|misc|miscellaneous|general|petty) /.test(text)) {
    return moved(r, name, [{ name: UNKNOWN_PARTY, under: c.books.get(UNKNOWN_PARTY.toLowerCase())?.under ?? LIABILITIES, paise: e.amountPaise }]);
  }
  // A new account named by only a part of what was said ("battery for clock" → Clock): the words were not understood.
  // (A known party with more words after its name is asked about below, not filed away here.)
  const mayBeParty = [...c.books.values()].some((l) => PARTY_GROUP.test(l.under) && plain(name).startsWith(plain(l.name)));
  if (fresh(name) && !e.toLedger && !mayBeParty && (isExpense(under) || /income/i.test(under)) && (isExpense(under) ? partOnly : vagueOnly)(name, text, who && (c.books.has(who.toLowerCase()) || new RegExp(` (to|from) ${plain(who).trim()} `).test(text)) ? who : '', c.clientName ?? '')) {
    return moved(r, name, [{ name: UNKNOWN_PARTY, under: c.books.get(UNKNOWN_PARTY.toLowerCase())?.under ?? LIABILITIES, paise: e.amountPaise }]);
  }
  if (fresh(name) && JUNK.test(name)) return fail(`The words do not name an account ("${name}" is not one): write in the remarks what this was for, or who it was paid to. Not posted`);
  if (e.direction !== 'out' || e.toLedger) return r;
  return (await settleSupplier(r, e, c)) ?? settleOwed(r, text, c);
}
