/**
 * The doubts an entry is held for, and what settles each one. Approving says "this is right": it can confirm a value
 * that is shown (a handwritten bill, a date), but it cannot supply one that is missing. So an entry whose words leave
 * the amount, the direction, the party or the purpose open is approved only after a person has filled that in — the
 * field itself, or the narration saying what it was.
 */
import { parseTextEntry } from '@ledgerlens/core';

const AMOUNT = ['amountPaise'], PARTY = ['partyName', 'payeeName', 'payerName'], NOTE = ['narration', 'remarks'];

export const DOUBTS: Readonly<Record<string, { fields: readonly string[]; ask: string }>> = {
  MULTI_AMOUNT: { fields: [...AMOUNT, ...NOTE], ask: 'The message has more than one amount. Correct the amount, or if the amount shown is right, write in the remarks what was paid and for what' },
  MULTI_TOTAL: { fields: [...AMOUNT, ...NOTE], ask: 'The bill shows more than one total. Enter the right amount, or say in the remarks which one it is' },
  BANK_AMOUNT_MISMATCH: { fields: AMOUNT, ask: 'The bank statement shows a different amount for this payment. Enter the right amount' },
  CAPTION_AMOUNT_MISMATCH: { fields: [...AMOUNT, ...NOTE], ask: 'The message and the attachment give different amounts. Enter the right amount, or say in the remarks which one is right' },
  DIRECTION_GUESSED: { fields: ['direction', ...NOTE], ask: 'It is not clear if the money came in or went out. Choose the direction, or write it in the remarks' },
  LEDGER_UNCLEAR: { fields: NOTE, ask: 'The message does not say clearly what this was for. Write it in the remarks (for a loan instalment: principal and interest)' },
  CAPTION_PURPOSE_MISMATCH: { fields: NOTE, ask: 'The message and the attachment give different purposes. Write in the remarks what it was for' },
  CAPTION_PARTY_MISMATCH: { fields: [...PARTY, ...NOTE], ask: 'The message and the attachment name different people. Correct the name, or say in the remarks who it was' },
  ASSET_SALE_UNCLEAR: { fields: NOTE, ask: 'This invoice sells an asset of the business. Write its cost and its depreciation so far in the remarks ("cost 80000 depreciation 30000"), or "ordinary sale" if it is goods' },
  PARTY_MISSING: { fields: PARTY, ask: 'The person or business is not named. Add the name' },
  LOOKS_LIKE_REQUEST: { fields: ['txnAt', ...NOTE], ask: 'The message asks for a payment or promises one; it does not say it was made. Enter the date it was paid, or say so in the remarks. If it was not paid, reject it' },
};

/** Questions an approval itself answers ("yes, it is someone else"): they stay on the entry until the field they ask about changes. */
const CONFIRMS: Readonly<Record<string, readonly string[]>> = {
  PARTY_UNCLEAR: PARTY, GSTIN_CONFLICT: PARTY, OPENING_OR_CAPITAL: [...AMOUNT, 'txnAt', 'accountId'], ALREADY_OWED: [...PARTY, ...AMOUNT],
};

const BILL_WORD = /\b(?:(against|towards)\s+)?(?:the\s+|your\s+|our\s+)?(?:bills?|invoices?|inv)\b\s*(no\b\.?|number\b|#)?\s*[:.-]?\s*([a-z0-9][a-z0-9/-]*)/gi;

/**
 * The bill a payment says it pays ("against bill VS/201", "invoice no 4471"). Digits alone are a bill number only after
 * "against", "towards" or "no": in "paid bill 5000" they are the amount.
 */
export function billReference(text: string | null | undefined): string | null {
  for (const m of (text ?? '').matchAll(BILL_WORD)) {
    const ref = m[3]!.replace(/[/-]+$/, '');
    if (/\d/.test(ref) && (m[1] || m[2] || /[a-z/-]/i.test(ref))) return ref;
  }
  return null;
}

export const withoutBillReference = (text: string): string => {
  const ref = billReference(text);
  return ref ? text.replace(ref, ' ') : text;
};

const num = (s: string | undefined) => (s ? Math.round(Number(s.replace(/,/g, '')) * 100) : 0);
/** A loan instalment the words split in full: principal + interest = the amount paid. */
export function instalmentSplit(text: string | null | undefined, amountPaise: number): { principalPaise: number; interestPaise: number } | null {
  const t = (text ?? '').toLowerCase();
  const part = (w: string) => num(new RegExp(`\\b${w}\\b[^\\d]{0,12}?(\\d[\\d,]*(?:\\.\\d{1,2})?)`).exec(t)?.[1]);
  const principalPaise = part('principal'), interestPaise = part('interest');
  return principalPaise > 0 && interestPaise > 0 && principalPaise + interestPaise === amountPaise ? { principalPaise, interestPaise } : null;
}

/** The words themselves settle it: the other number is the bill's, or the parts of the instalment add up. */
function settledByWords(flag: string, text: string, amountPaise: number | null): boolean {
  if (amountPaise == null) return false;
  if ((flag === 'MULTI_AMOUNT' || flag === 'LEDGER_UNCLEAR') && instalmentSplit(text, amountPaise)) return true;
  if (flag !== 'MULTI_AMOUNT' || !billReference(text)) return false;
  const e = parseTextEntry(withoutBillReference(text), new Date());
  return !e.flags.includes('MULTI_AMOUNT') && e.amountPaise === amountPaise;
}

export interface DoubtfulEntry { flags: readonly string[]; amountPaise: number | null; partyName: string | null; text: string }

/** What still has to be filled in before the entry can be approved ([] = nothing). `edited`: fields a person changed. */
export function openDoubts(t: DoubtfulEntry, edited: ReadonlySet<string>): string[] {
  return t.flags.filter((f) => {
    const d = DOUBTS[f];
    if (!d) return false;
    if (f === 'PARTY_MISSING') return !t.partyName;
    return !d.fields.some((x) => edited.has(x)) && !settledByWords(f, t.text, t.amountPaise);
  }).map((f) => DOUBTS[f]!.ask);
}

/** Doubts an edit of other fields does not settle: they stay on the entry. */
export const doubtsKept = (flags: readonly string[], changed: readonly string[]): string[] =>
  flags.filter((f) => { const on = DOUBTS[f]?.fields ?? CONFIRMS[f]; return on && !on.some((x) => changed.includes(x)); });
