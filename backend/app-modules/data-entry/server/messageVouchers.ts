/**
 * What a WhatsApp message means (core/caption-accounting) → how its Ledger entry is posted. The voucher itself is
 * still built by the shared posting rules (ledger/ui/auditos-export): this only names the account on the other side.
 * The one thing those rules have no entry for, a journal (depreciation, a provision, a discount), is written here in
 * the same rows. A ledger the books already have is used before a new one is made; two that fit are never chosen
 * between — the entry waits with the reason.
 */
import type { AccountingIntent, LedgerSide } from '@ledgerlens/core/caption-accounting';
import type { BookEntry } from '@ledgerlens/core/books-model';
import { businessNameMatches } from '@ledgerlens/core/extraction/bill';
import { findBankInText, normalizeBankName, ownBankAccount } from '@ledgerlens/core';
import { sameName } from './accountingRules';
import { headFromCaption, keepsOnParty, type AuditosRows } from '../../ledger/ui/auditos-export';

export type BooksLedgers = Map<string, { name: string; under: string }>;
export interface BankAccountRef { id: string; kind: string; bankName: string; nickname?: string | null; accountType?: 'current' | 'savings' | null }
export type MessagePosting = { entries: BookEntry[] } | { rows: AuditosRows } | { error: string };

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const DEBTORS = 'Sundry Debtors', CREDITORS = 'Sundry Creditors';
const PERSON_GROUPS = new Set([DEBTORS, CREDITORS]);

/** The books' own ledger of a person / business: the same name, else the one ledger that can only be them. */
export function partyLedger(name: string, under: string, books: BooksLedgers, exact = false): { name: string; under: string } | 'many' | null {
  const own = books.get(name.toLowerCase());
  if (own && PERSON_GROUPS.has(own.under)) return own;
  // `exact`: only the party itself, never one whose name merely contains it ("Mani" is not "Mani Traders").
  if (exact) {
    const same = [...books.values()].filter((l) => PERSON_GROUPS.has(l.under) && sameName(l.name, name) === 'same');
    const mine = same.filter((l) => l.under === under);
    return (mine.length ? mine : same).length > 1 ? 'many' : (mine[0] ?? same[0] ?? null);
  }
  const words = name.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 3);
  const fits = [...books.values()].filter((l) => PERSON_GROUPS.has(l.under) && (businessNameMatches(l.name, name) || (words.length > 0 && words.every((w) => l.name.toLowerCase().split(/[^a-z0-9]+/).includes(w)))));
  const side = fits.filter((l) => l.under === under);
  const pool = side.length ? side : fits;
  return pool.length === 1 ? pool[0]! : pool.length ? 'many' : null;
}

const unclear = (party: string) => `More than one party in Books could be "${party}": name it in full in the Ledger. Not posted`;

/** The ledger a side names: the party's account, the books' own ledger of that kind, or a new one under its group. */
function sideLedger(s: LedgerSide, party: string, books: BooksLedgers, exact = false): { name: string; under: string } | { error: string } {
  if (s.party && s.name === '{party}') {
    const hit = partyLedger(party, s.under, books, exact);
    return hit === 'many' ? { error: unclear(party) } : (hit ?? { name: party, under: s.under });
  }
  const name = s.name.replace('{party}', party);
  const own = books.get(name.toLowerCase());
  if (own) return own;
  if (s.match) {
    const re = new RegExp(s.match, 'i');
    const fits = [...books.values()].filter((l) => l.under === s.under && re.test(l.name));
    if (fits.length === 1) return fits[0]!;
    if (fits.length > 1) return { error: `Books has more than one ledger this could be (${fits.slice(0, 3).map((l) => l.name).join(', ')}): post it by hand. Not posted` };
  }
  return { name, under: s.under };
}

/** A journal in the same rows the shared posting rules write. */
function journalRows(e: BookEntry, dr: { name: string; under: string }, cr: { name: string; under: string }): AuditosRows {
  const key = e.shortId || e.id;
  const date = new Date(new Date(e.txnAt).getTime() + 330 * 60_000).toISOString().slice(0, 10);
  const amount = (e.amountPaise / 100).toFixed(2);
  const note = clean(e.narration);
  return {
    ledgers: [dr, cr].map((l) => [l.name, l.under, '0', 'dr', '', '', '']),
    vouchers: [[key, 'Journal', date, '', dr.name, 'dr', amount, note, ''], [key, 'Journal', date, '', cr.name, 'cr', amount, note, '']],
    voucherCount: 1,
    errors: [],
    bills: [],
  };
}

const INCOMES = 'Indirect Incomes';
/**
 * Income earned and not yet received ("accrued interest income 5000", "commission receivable", "interest accrued on
 * fixed deposit"): Dr Accrued … Receivable / Cr … Income. The message reader gives every accrual as an expense owed;
 * null when the words do not say income, and that reading stands.
 */
export function accruedIncome(e: BookEntry, acct: AccountingIntent): { dr: LedgerSide; cr: LedgerSide } | null {
  const j = acct.kind === 'journal' ? acct.journal : undefined;
  if (!j || j.cr.under !== 'Current Liabilities' || !/ Payable$/.test(j.cr.name)) return null;
  const t = ` ${clean(`${e.caption ?? ''} ${e.narration ?? ''}`).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ')} `.replace(/ income tax /g, ' ');
  const earned = / (income|receivable|earned) /.test(t) || (/ interest /.test(t) && / (fixed deposits?|fd|fdr|deposits?|investments?) /.test(t));
  if (!earned || / (payable|provision|expenses?) /.test(t)) return null;
  const words = j.dr.name.split(/\s+/).filter((w) => !/^(income|receivable|earned|accrued|outstanding)$/i.test(w));
  const base = /^interest$/i.test(words[0] ?? '') ? 'Interest' : words.join(' ');
  if (!base) return null;
  const b = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    dr: { name: `Accrued ${base} Receivable`, under: 'Current Assets', match: `^(accrued |outstanding )?${b}( income)? (receivable|accrued)$` },
    cr: { name: `${base} Income`, under: INCOMES, match: `^${b} (income|received|earned)( a/?c)?$` },
  };
}

/** Money received from a customer whose debt was written off before: income, not their account and not a new bad debt. */
export const BAD_DEBTS_RECOVERED = { name: 'Bad Debts Recovered', under: INCOMES } as const;
export function badDebtRecovered(e: BookEntry, acct: AccountingIntent | undefined): boolean {
  if (e.bill || (e.source !== 'text' && e.direction !== 'in') || (acct && !['journal', 'receipt', 'payment'].includes(acct.kind))) return false;
  const t = ` ${clean(`${e.caption ?? ''} ${e.narration ?? ''}`).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ')} `;
  if (/ (not|never|cannot|cant|unable|no|irrecoverable|unrecoverable) /.test(t)) return false;
  return / (bad debts?|written off|wrote off|write off) /.test(t) && / (recovered|recovery|received back|got back) /.test(t);
}

/**
 * The posting of one entry whose message was read. `steady`: leave out what the books' ledgers add (a payment that
 * names nothing but a person already in Books), so a voucher posted before that person was known is left as it is.
 */
export function messagePosting(e: BookEntry, acct: AccountingIntent, books: BooksLedgers, accounts: BankAccountRef[], steady = false, exact = false): MessagePosting {
  const party = clean(e.partyName);
  // A bill is booked from the bill; a transfer's other side is already in the Ledger.
  if (e.expenseBill || e.cashBook || e.loan || (e.transferId && acct.kind !== 'journal')) return { entries: [e] };
  if (e.bill) {
    const under = e.bill.kind === 'sale' || e.bill.kind === 'sale_return' ? DEBTORS : CREDITORS;
    const hit = e.isCash || !party || e.source !== 'text' ? null : partyLedger(party, under, books, exact);
    if (hit === 'many') return { error: unclear(party) };
    return { entries: [hit ? { ...e, partyName: hit.name } : e] };
  }
  // `steady` keeps the older reading, so a voucher already in Books from it is recognised and left as it is.
  if (!steady && badDebtRecovered(e, acct)) {
    if (!party) return { error: 'The message does not name whose bad debt was recovered: add the party in the Ledger. Not posted' };
    const own = [...books.values()].filter((l) => l.under === INCOMES && /\bbad debts?\b.*\brecover/i.test(l.name));
    const said = clean(`${e.caption ?? ''} ${e.narration ?? ''}`).toLowerCase();
    const cash = e.isCash || /\bcash\b/.test(said);
    const banks = accounts.filter((a) => a.kind === 'bank');
    const bank = findBankInText(said);
    const account = e.bookAccountId ?? (cash ? null : bank ? ownBankAccount(accounts, { bank }) : banks.length === 1 ? banks[0]!.id : null);
    return { entries: [{ ...e, direction: 'in', isCash: cash, bookAccountId: account, accountId: account, payFor: null, toLedger: own.length === 1 ? own[0]! : { ...BAD_DEBTS_RECOVERED } }] };
  }
  if (acct.ownMove && !party) return { error: 'The bank accounts of this transfer are not clear: choose them in the Ledger. Not posted' };
  if (acct.needsParty && !party) return { error: 'The message does not name the person or business: add the party in the Ledger. Not posted' };
  if (acct.kind === 'contra' && acct.contra) {
    const c = acct.contra;
    const typed = !!(c.fromType || c.toType || c.fromId || c.toId);
    const otherBank = typed ? accounts.filter((a) => c.from === 'bank' && c.to === 'bank' && a.id === ownBankAccount(accounts, { id: c.toId, bank: c.toBank, type: c.toType })) : c.to === 'bank' && c.from === 'bank' ? accounts.filter((a) => a.kind === 'bank' && normalizeBankName(a.bankName) === c.toBank) : [];
    if (c.from === 'bank' && c.to === 'bank' && (otherBank.length !== 1 || (typed && (!e.accountId || otherBank[0]!.id === e.accountId)))) return { error: 'The two bank accounts of this transfer are not clear: post it by hand. Not posted' };
    const bankOut = c.from === 'bank';
    const pair = `message:${e.id}`;
    const bank: BookEntry = { ...e, direction: bankOut ? 'out' : 'in', transferId: pair };
    const other: BookEntry = { ...e, direction: bankOut ? 'in' : 'out', transferId: pair, ...(otherBank.length ? { bookAccountId: otherBank[0]!.id, accountId: otherBank[0]!.id, isCash: false } : { bookAccountId: null, accountId: null, isCash: true }) };
    return { entries: [bank, other] };
  }
  if (acct.kind === 'journal' && acct.journal && e.source === 'text') {
    const j = (steady ? null : accruedIncome(e, acct)) ?? acct.journal;
    const dr = sideLedger(j.dr, party, books, exact), cr = sideLedger(j.cr, party, books, exact);
    if ('error' in dr) return dr;
    if ('error' in cr) return cr;
    return { rows: journalRows(e, dr, cr) };
  }
  if (e.toLedger) return { entries: [e] };
  if (acct.ledger) {
    const l = sideLedger(acct.ledger, party, books, exact);
    return 'error' in l ? l : { entries: [{ ...e, toLedger: l }] };
  }
  if (!party) return { entries: [e] };
  if (acct.payFor) {
    const under = acct.payFor === 'customer' ? DEBTORS : CREDITORS;
    const hit = partyLedger(party, under, books, exact);
    if (hit === 'many') return { error: unclear(party) };
    return { entries: [hit ? { ...e, payFor: null, toLedger: hit } : { ...e, payFor: acct.payFor }] };
  }
  // Nothing but a person named: one who has an account in Books is paid (pays) on it.
  const said = e.purpose !== undefined ? e.purpose : e.caption;
  if (!steady && !headFromCaption(said, e.direction) && (e.direction === 'in' || !keepsOnParty(said))) {
    const under = e.direction === 'out' ? CREDITORS : DEBTORS;
    const hit = partyLedger(party, under, books, exact);
    if (hit && hit !== 'many' && hit.under === under) return { entries: [{ ...e, toLedger: hit }] };
  }
  return { entries: [e] };
}
