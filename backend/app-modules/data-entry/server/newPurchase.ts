/**
 * Bought, or paid off? A message that says goods were bought is a new purchase, and its voucher is a Purchase even when
 * the photo is a payment's: Dr Purchases / Cr the bank or cash it was paid from, in one voucher, as a bill paid on the
 * spot is booked. It is a Payment only when the purchase is in the books already (the supplier's bill, or money still
 * owed to them): then it settles that, and the goods are not counted a second time.
 */
import { captionChecks, interpretCaption } from '@ledgerlens/core/caption';
import type { BookEntry } from '@ledgerlens/core/books-model';
import { creditExpense, type AuditosRows } from '../../ledger/ui/auditos-export';
import { plainBuying } from './buyWords';
import { sameName } from './partyNameMatch';

const TYPE = 1, LEDGER = 4, SIDE = 5;
const BOUGHT = /\b(purchas(e|ed|es|ing)|bought)\b/i;
/** Words that pay for an earlier purchase, or ahead of one, or send it back. */
const NOT_NEW = /\b(against|towards|balance|previous|old|pending|due|dues|settle(d|ment)?|bills?|invoices?|advance|adv|returns?|returned|refund(ed)?|orders?|ordered|part payment)\b/i;
const DAY = 86_400_000;

/** Do these words say goods were bought to sell or use up? Read by the caption's own rules; an asset or a home item is not. */
export function saysBought(words: string | null | undefined): boolean {
  const text = plainBuying(words).trim();
  if (!BOUGHT.test(text) || NOT_NEW.test(text)) return false;
  const said = interpretCaption(text, [], []);
  if (!said?.acct) return false;
  if (said.acct.payFor === 'supplier') return true;
  // Who sold it is left out: named, the caption reader answers "a payment to them" whatever was bought.
  const acct = captionChecks({ ...said, party: null }, { amountPaise: null, direction: 'outflow', parties: [] }).acct;
  return !!acct?.sure && (acct.kind === 'purchase' || acct.ledger?.name === 'Purchases');
}

/** "iron rod purchase", "milk purchase today": a purchase of something, whatever it is. */
export const namesPurchase = (words: string | null | undefined): boolean => { const t = plainBuying(words); return BOUGHT.test(t) && !NOT_NEW.test(t); };

export const paysForGoods = (e: BookEntry) =>
  e.direction === 'out' && !e.bill && !e.expenseBill && !e.toLedger && !e.loan && !e.transferId && !e.cashBook && saysBought(e.caption ?? (e.source === 'text' ? e.narration : null));

/**
 * The "bought" payments whose purchase is already in the Ledger as the supplier's own bill. A bill of the very amount
 * comes first; else what that supplier's bills still leave to pay. A bill dated long after the payment is another purchase.
 */
export function paymentsOfBills(entries: BookEntry[]): Set<string> {
  const out = new Set<string>();
  const bought = entries.filter((e) => paysForGoods(e) && e.partyName?.trim());
  if (!bought.length) return out;
  const isBought = new Set(bought.map((e) => e.id));
  const bills = entries.filter((e) => ((e.bill?.kind === 'purchase' && !e.isCash) || (e.expenseBill && creditExpense(e))) && e.partyName?.trim());
  const no = (x: string | null | undefined) => (x ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const at = (e: BookEntry) => Date.parse(e.txnAt);
  const taken = new Set<string>();
  const used = new Map<string, number>(); // what earlier "bought" payments of a supplier already settled
  const key = (e: BookEntry) => e.partyName!.trim().toLowerCase();
  for (const e of bought) {
    // (A bill joined to its own payment is one entry that carries the bill's number: nothing else to settle.)
    if (e.againstBill && bills.some((b) => no(b.bill?.billNo) === no(e.againstBill) && sameName(b.partyName!, e.partyName!) !== 'no')) { out.add(e.id); continue; }
    const near = bills.filter((b) => at(b) <= at(e) + 30 * DAY);
    const same = near.find((b) => !taken.has(b.id) && b.amountPaise === e.amountPaise && Math.abs(at(b) - at(e)) <= 90 * DAY && sameName(b.partyName!, e.partyName!) !== 'no');
    const mine = (x: BookEntry) => !!x.partyName?.trim() && sameName(x.partyName, e.partyName!) === 'same';
    const owed = near.filter(mine).reduce((n, b) => n + b.amountPaise, 0)
      - entries.filter((x) => mine(x) && !isBought.has(x.id) && ((x.direction === 'out' && !x.bill && !x.expenseBill) || x.bill?.kind === 'purchase_return')).reduce((n, x) => n + x.amountPaise, 0)
      - (used.get(key(e)) ?? 0);
    if (!same && owed <= 0) continue;
    if (same) { if (owed <= 0 && mine(same)) continue; taken.add(same.id); }
    used.set(key(e), (used.get(key(e)) ?? 0) + e.amountPaise);
    out.add(e.id);
  }
  return out;
}

/** Money paid straight into a purchase ledger is the purchase itself: the same lines, as a Purchase voucher. */
export function asPurchaseVouchers(r: AuditosRows): AuditosRows {
  const under = new Map(r.ledgers.map((l) => [l[0]!.toLowerCase(), l[1]!]));
  const byKey = new Map<string, string[][]>();
  for (const v of r.vouchers) byKey.set(v[0]!, [...(byKey.get(v[0]!) ?? []), v]);
  const buys = new Set([...byKey].filter(([, ls]) => {
    const dr = ls.filter((l) => l[SIDE] === 'dr').map((l) => under.get(l[LEDGER]!.toLowerCase()) ?? '');
    return ls[0]![TYPE] === 'Payment' && dr.some((u) => /^purchase accounts$/i.test(u)) && dr.every((u) => /^(purchase accounts|duties & taxes)$/i.test(u));
  }).map(([k]) => k));
  return buys.size ? { ...r, vouchers: r.vouchers.map((v) => (buys.has(v[0]!) ? v.map((c, i) => (i === TYPE ? 'Purchase' : c)) : v)) } : r;
}
