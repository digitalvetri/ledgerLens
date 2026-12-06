/**
 * How a bill / invoice was paid, decided by fixed word rules from what the bill PRINTS (the AI only copies the text).
 * One clear mode → that mode. Nothing printed, credit terms, or two different modes ("Cash / UPI") → null: nothing is
 * guessed, and the entry is booked as it always was (the party owes / is owed until a payment settles it).
 */
import type { BillPayMode } from './extraction/schema';

const RULES: [BillPayMode, RegExp][] = [
  // Card first: "credit card" / "debit card" must not read as credit terms or as a bank transfer.
  ['card', /\b(credit|debit)\s*card\b|\bcard\b|\bvisa\b|\bmaster\s*card\b|\brupay\b|\bpos\b|\bswipe/],
  ['upi', /\bupi\b|\bg\s*pay\b|google\s*pay|phone\s*pe|\bpaytm\b|\bbhim\b|\bvpa\b|@[a-z]{2,}\b/],
  ['bank_transfer', /\bneft\b|\brtgs\b|\bimps\b|bank\s*transfer|net\s*banking|online\s*transfer|\ba\/c\s*transfer\b|\bfund\s*transfer\b/],
  ['cheque', /\bcheque\b|\bchq\b|\bcheck\s*no\b|\bdd\s*no\b|demand\s*draft/],
  ['cash', /\bcash\b/],
];
/** Credit terms: the money has NOT moved yet. */
const CREDIT_TERMS = /\bon\s*credit\b|\bcredit\s*(sale|bill|purchase|terms?|period|\d+\s*days?)\b|\b(due|payable)\s*(on|by|within|in)\b|\bnet\s*\d+\b|\bunpaid\b|\bbalance\s*due\b|\bto\s*pay\b/;

/** The single payment mode the text states, or null (none, credit terms, or more than one). */
export function payModeFromText(...texts: (string | null | undefined)[]): BillPayMode | null {
  const t = texts.filter(Boolean).join(' | ').toLowerCase();
  if (!t.trim()) return null;
  const found = new Set(RULES.filter(([, re]) => re.test(t)).map(([m]) => m));
  // "Credit card" is a card payment, not credit terms.
  if (CREDIT_TERMS.test(t.replace(/\b(credit|debit)\s*card\b/g, ''))) return null;
  return found.size === 1 ? [...found][0]! : null;
}

/** The text states credit terms ("Credit 30 days", "Balance due", "Unpaid"): the money has not moved yet. */
export function saysCredit(...texts: (string | null | undefined)[]): boolean {
  const t = texts.filter(Boolean).join(' | ').toLowerCase().replace(/\b(credit|debit)\s*card\b/g, '');
  return CREDIT_TERMS.test(t);
}

/** The text says the bill was settled ("Paid", "Received", "Settled") without saying how. */
export function saysPaid(...texts: (string | null | undefined)[]): boolean {
  const t = texts.filter(Boolean).join(' | ').toLowerCase();
  return !saysCredit(t) && /\b(paid|received|recd|rcvd|settled)\b/.test(t);
}

/** A "customer" that is itself a cash sale ("Walk-in Customer (Cash Sale)", "Cash Customer", "Cash"). */
export function isCashParty(name: string | null | undefined): boolean {
  return /^\s*cash\s*$|\bcash\s*(sale|sales|customer|buyer|party|a\/?c)\b|\bcounter\s*sale\b/i.test(name ?? '');
}
