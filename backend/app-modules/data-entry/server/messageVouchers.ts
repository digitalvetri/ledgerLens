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
import { normalizeBankName, ownBankAccount } from '@ledgerlens/core';
import { headFromCaption, keepsOnParty, type AuditosRows } from '../../ledger/ui/auditos-export';

export type BooksLedgers = Map<string, { name: string; under: string }>;
export interface BankAccountRef { id: string; kind: string; bankName: string; nickname?: string | null; accountType?: 'current' | 'savings' | null }
export type MessagePosting = { entries: BookEntry[] } | { rows: AuditosRows } | { error: string };

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const DEBTORS = 'Sundry Debtors', CREDITORS = 'Sundry Creditors';
const PERSON_GROUPS = new Set([DEBTORS, CREDITORS]);

/** The books' own ledger of a person / business: the same name, else the one ledger that can only be them. */
export function partyLedger(name: string, under: string, books: BooksLedgers): { name: string; under: string } | 'many' | null {
  const own = books.get(name.toLowerCase());
  if (own && PERSON_GROUPS.has(own.under)) return own;
  const words = name.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 3);
  const fits = [...books.values()].filter((l) => PERSON_GROUPS.has(l.under) && (businessNameMatches(l.name, name) || (words.length > 0 && words.every((w) => l.name.toLowerCase().split(/[^a-z0-9]+/).includes(w)))));
  const side = fits.filter((l) => l.under === under);
  const pool = side.length ? side : fits;
  return pool.length === 1 ? pool[0]! : pool.length ? 'many' : null;
}

const unclear = (party: string) => `More than one party in Books could be "${party}": name it in full in the Ledger. Not posted`;

/** The ledger a side names: the party's account, the books' own ledger of that kind, or a new one under its group. */
function sideLedger(s: LedgerSide, party: string, books: BooksLedgers): { name: string; under: string } | { error: string } {
  if (s.party && s.name === '{party}') {
    const hit = partyLedger(party, s.under, books);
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

/**
 * The posting of one entry whose message was read. `steady`: leave out what the books' ledgers add (a payment that
 * names nothing but a person already in Books), so a voucher posted before that person was known is left as it is.
 */
export function messagePosting(e: BookEntry, acct: AccountingIntent, books: BooksLedgers, accounts: BankAccountRef[], steady = false): MessagePosting {
  const party = clean(e.partyName);
  // A bill is booked from the bill; a transfer's other side is already in the Ledger.
  if (e.expenseBill || e.cashBook || e.loan || (e.transferId && acct.kind !== 'journal')) return { entries: [e] };
  if (e.bill) {
    const under = e.bill.kind === 'sale' || e.bill.kind === 'sale_return' ? DEBTORS : CREDITORS;
    const hit = e.isCash || !party || e.source !== 'text' ? null : partyLedger(party, under, books);
    if (hit === 'many') return { error: unclear(party) };
    return { entries: [hit ? { ...e, partyName: hit.name } : e] };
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
    const dr = sideLedger(acct.journal.dr, party, books), cr = sideLedger(acct.journal.cr, party, books);
    if ('error' in dr) return dr;
    if ('error' in cr) return cr;
    return { rows: journalRows(e, dr, cr) };
  }
  if (e.toLedger) return { entries: [e] };
  if (acct.ledger) {
    const l = sideLedger(acct.ledger, party, books);
    return 'error' in l ? l : { entries: [{ ...e, toLedger: l }] };
  }
  if (!party) return { entries: [e] };
  if (acct.payFor) {
    const under = acct.payFor === 'customer' ? DEBTORS : CREDITORS;
    const hit = partyLedger(party, under, books);
    if (hit === 'many') return { error: unclear(party) };
    return { entries: [hit ? { ...e, payFor: null, toLedger: hit } : { ...e, payFor: acct.payFor }] };
  }
  // Nothing but a person named: one who has an account in Books is paid (pays) on it.
  const said = e.purpose !== undefined ? e.purpose : e.caption;
  if (!steady && !headFromCaption(said, e.direction) && (e.direction === 'in' || !keepsOnParty(said))) {
    const under = e.direction === 'out' ? CREDITORS : DEBTORS;
    const hit = partyLedger(party, under, books);
    if (hit && hit !== 'many' && hit.under === under) return { entries: [{ ...e, toLedger: hit }] };
  }
  return { entries: [e] };
}
