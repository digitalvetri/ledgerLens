import { isBankTransferRef } from './utr';
import type { Normalized } from './extraction/normalize';
import type { NormalizedBill } from './extraction/bill';
import { formatInr } from './money';

/** §9.1 rule codes. */
export const FLAGS = {
  AMOUNT_MISSING: 'AMOUNT_MISSING',
  AMOUNT_RANGE: 'AMOUNT_RANGE',
  UTR_FORMAT: 'UTR_FORMAT',
  UTR_MISSING: 'UTR_MISSING',
  DATE_FUTURE: 'DATE_FUTURE',
  DATE_STALE: 'DATE_STALE',
  DATE_MISSING: 'DATE_MISSING',
  INVOICE_DATE_MISSING: 'INVOICE_DATE_MISSING',
  DATE_FROM_MESSAGE: 'DATE_FROM_MESSAGE',
  AMOUNT_INFERRED: 'AMOUNT_INFERRED',
  STATUS_NOT_SUCCESS: 'STATUS_NOT_SUCCESS',
  LOW_CONF_FIELD: 'LOW_CONF_FIELD',
  VPA_FORMAT: 'VPA_FORMAT',
  MULTI_TXN: 'MULTI_TXN',
  EDIT_SUSPECTED: 'EDIT_SUSPECTED',
  DUP_UTR: 'DUP_UTR',
  DUP_IMAGE: 'DUP_IMAGE',
  DUP_INVOICE: 'DUP_INVOICE',
  DUP_IMAGE_SIMILAR: 'DUP_IMAGE_SIMILAR',
  // §5.5 bills
  BILL_TOTAL_MISSING: 'BILL_TOTAL_MISSING',
  MULTI_TOTAL: 'MULTI_TOTAL',
  // proof merge / text entries / tally (used by the rest of the system)
  POSSIBLE_SAME_PAYMENT: 'POSSIBLE_SAME_PAYMENT',
  MULTI_AMOUNT: 'MULTI_AMOUNT',
  DIRECTION_GUESSED: 'DIRECTION_GUESSED',
  // invoices / notes read from Client Documents
  INVOICE_TAX_MISMATCH: 'INVOICE_TAX_MISMATCH',
  GSTIN_FORMAT: 'GSTIN_FORMAT',
  INVOICE_NO_MISSING: 'INVOICE_NO_MISSING',
  PARTY_MISSING: 'PARTY_MISSING',
  INVOICE_SIDE_UNCLEAR: 'INVOICE_SIDE_UNCLEAR',
  NOTE_MEANING_UNCLEAR: 'NOTE_MEANING_UNCLEAR',
  GST_SPLIT: 'GST_SPLIT',
  // handwritten bills / slips / expense notes: a person always checks them against the photo
  HANDWRITTEN: 'HANDWRITTEN',
  UNREADABLE_PART: 'UNREADABLE_PART',
  LINES_NOT_TOTAL: 'LINES_NOT_TOTAL',
  CASH_OVER_LIMIT: 'CASH_OVER_LIMIT',
  GST_TYPE_WRONG: 'GST_TYPE_WRONG',
  // the WhatsApp caption and the attachment disagree: held until the client says which is right (never guessed)
  CAPTION_AMOUNT_MISMATCH: 'CAPTION_AMOUNT_MISMATCH',
  // the bank statement has this UPI number with another amount
  BANK_AMOUNT_MISMATCH: 'BANK_AMOUNT_MISMATCH',
  CAPTION_PARTY_MISMATCH: 'CAPTION_PARTY_MISMATCH',
  CAPTION_AMBIGUOUS: 'CAPTION_AMBIGUOUS',
  CAPTION_PURPOSE_MISMATCH: 'CAPTION_PURPOSE_MISMATCH',
  CAPTION_COMPANY_MISMATCH: 'CAPTION_COMPANY_MISMATCH',
  // the words do not say which account the money belongs to (never guessed)
  LEDGER_UNCLEAR: 'LEDGER_UNCLEAR',
  // money moved between the client's own accounts, but not which ones
  BANK_UNCLEAR: 'BANK_UNCLEAR',
  // set by the Books sync only: s.17(5) may block this bill's input GST, and its words do not settle it
  ITC_UNCLEAR: 'ITC_UNCLEAR',
  ASSET_SALE_UNCLEAR: 'ASSET_SALE_UNCLEAR',
  PARTY_UNCLEAR: 'PARTY_UNCLEAR',
  GSTIN_CONFLICT: 'GSTIN_CONFLICT',
  OPENING_OR_CAPITAL: 'OPENING_OR_CAPITAL',
  ALREADY_OWED: 'ALREADY_OWED',
} as const;
export type FlagCode = (typeof FLAGS)[keyof typeof FLAGS];
export type Severity = 'critical' | 'warning' | 'duplicate';

export const FLAG_META: Record<FlagCode, { severity: Severity; label: string }> = {
  AMOUNT_MISSING: { severity: 'critical', label: 'Amount missing or unreadable' },
  AMOUNT_RANGE: { severity: 'critical', label: 'Amount out of range' },
  UTR_FORMAT: { severity: 'critical', label: 'UTR is not 12 digits' },
  UTR_MISSING: { severity: 'critical', label: 'No UTR or transaction ID' },
  DATE_FUTURE: { severity: 'critical', label: 'Date is after the message was posted' },
  DATE_STALE: { severity: 'warning', label: 'Payment is more than 45 days older than the message' },
  DATE_MISSING: { severity: 'warning', label: 'No date on the screenshot or bill — message time used' },
  INVOICE_DATE_MISSING: { severity: 'critical', label: 'No date printed on the invoice — its issue date is needed (never guessed)' },
  AMOUNT_INFERRED: { severity: 'critical', label: 'The amount was worked out, not read from the document — confirm it before it is posted' },
  DATE_FROM_MESSAGE: { severity: 'critical', label: 'No date shown — the time WhatsApp received it is not taken as the transaction date; confirm the date' },
  STATUS_NOT_SUCCESS: { severity: 'critical', label: 'Payment not shown as successful' },
  LOW_CONF_FIELD: { severity: 'critical', label: 'A key field is hard to read' },
  VPA_FORMAT: { severity: 'warning', label: 'UPI ID looks malformed' },
  MULTI_TXN: { severity: 'critical', label: 'More than one transaction in the image' },
  EDIT_SUSPECTED: { severity: 'critical', label: 'Screenshot may be edited' },
  DUP_UTR: { severity: 'duplicate', label: 'UTR already recorded' },
  DUP_IMAGE: { severity: 'duplicate', label: 'Same image already received' },
  DUP_INVOICE: { severity: 'duplicate', label: 'Same invoice already in the Ledger' },
  DUP_IMAGE_SIMILAR: { severity: 'critical', label: 'Looks like an image already received' },
  BILL_TOTAL_MISSING: { severity: 'critical', label: 'Bill total missing or unreadable' },
  MULTI_TOTAL: { severity: 'critical', label: 'Bill shows several different totals — pick the amount paid' },
  POSSIBLE_SAME_PAYMENT: { severity: 'critical', label: 'May be the same payment as another entry' },
  MULTI_AMOUNT: { severity: 'critical', label: 'Message has more than one amount' },
  DIRECTION_GUESSED: { severity: 'critical', label: 'Not sure if money came in or went out' },
  INVOICE_TAX_MISMATCH: { severity: 'critical', label: 'Taxable value + GST does not add up to the invoice total' },
  GSTIN_FORMAT: { severity: 'warning', label: 'GSTIN on the invoice looks wrong' },
  INVOICE_NO_MISSING: { severity: 'critical', label: 'Invoice / bill number missing' },
  PARTY_MISSING: { severity: 'critical', label: 'Customer / supplier name missing' },
  INVOICE_SIDE_UNCLEAR: { severity: 'critical', label: 'Not clear if the client issued this invoice or received it' },
  NOTE_MEANING_UNCLEAR: { severity: 'critical', label: 'The debit note does not say what it is for (goods returned or an extra charge) or who it adjusts — ask the client' },
  GST_SPLIT: { severity: 'critical', label: 'GST split looks wrong (CGST ≠ SGST, or both CGST/SGST and IGST)' },
  HANDWRITTEN: { severity: 'critical', label: 'Handwritten bill — check it against the photo' },
  UNREADABLE_PART: { severity: 'critical', label: 'Part of the document cannot be read — a clearer copy is needed' },
  LINES_NOT_TOTAL: { severity: 'critical', label: 'The items written do not add up to the total' },
  CASH_OVER_LIMIT: { severity: 'warning', label: 'Cash payment above ₹10,000 — may not be allowed as a cost (Income Tax sec. 40A(3))' },
  GST_TYPE_WRONG: { severity: 'critical', label: 'Wrong GST type for the place of supply (same state → CGST + SGST; other state → IGST)' },
  CAPTION_AMOUNT_MISMATCH: { severity: 'critical', label: 'The amount in the WhatsApp message is not the amount on the attachment — ask the client which is right' },
  BANK_AMOUNT_MISMATCH: { severity: 'critical', label: 'The bank statement shows a different amount for this payment — check and correct the amount' },
  BANK_UNCLEAR: { severity: 'critical', label: 'Which bank account? Choose it below' },
  ITC_UNCLEAR: { severity: 'critical', label: 'Can the GST on this bill be claimed? Approve to claim it, or first add "no ITC" to the description so the GST goes into the cost' },
  LEDGER_UNCLEAR: { severity: 'critical', label: 'The message does not say clearly what this was for — ask the client' },
  ASSET_SALE_UNCLEAR: { severity: 'critical', label: 'This invoice sells an asset of the business, not its goods: write the asset\'s cost and depreciation so far in the remarks ("cost 80000 depreciation 30000"), or "ordinary sale" if it is goods' },
  PARTY_UNCLEAR: { severity: 'critical', label: 'This name is close to a party already in Books. Correct the name if it is the same one, or approve if it is someone else' },
  GSTIN_CONFLICT: { severity: 'critical', label: 'The invoice prints a GSTIN of another business than this party has in Books. Correct the party, or approve if it is right' },
  OPENING_OR_CAPITAL: { severity: 'critical', label: 'This capital is the same amount as the bank\'s opening balance. Reject it if it is the opening balance, or approve if it is separate money' },
  ALREADY_OWED: { severity: 'critical', label: 'The same amount is already pending with this person. Save it only if this is one more on top of that' },
  CAPTION_AMBIGUOUS: { severity: 'critical', label: 'More than one earlier WhatsApp message could describe this file — ask the client which one it goes with' },
  CAPTION_PARTY_MISMATCH: { severity: 'critical', label: 'The WhatsApp message names a different person than the attachment — ask the client who was paid / who paid' },
  CAPTION_PURPOSE_MISMATCH: { severity: 'critical', label: 'The WhatsApp message says the money was for something the attachment does not show — ask the client what it was for' },
  CAPTION_COMPANY_MISMATCH: { severity: 'critical', label: 'The WhatsApp message names another company, not this client — ask the client whose books it belongs to' },
};

/**
 * Where an entry that cannot post waits — readability is never confused with accounting:
 * - review: a person must interpret it (handwriting, a screenshot that may be edited, a possible duplicate payment);
 * - recheck: printed, but a value cannot be read (blur, cut off, faint) — only those parts are asked for again;
 * - correction: readable, but the figures / facts do not hold together (tax mismatch, GST split, missing invoice no.…,
 *   or the WhatsApp caption and the attachment disagree — a clarification for the client) — held off the books with
 *   the exact issue; it is not a Review item.
 */
export type HoldKind = 'review' | 'recheck' | 'correction';
export const REVIEW_FLAGS: readonly FlagCode[] = ['HANDWRITTEN', 'EDIT_SUSPECTED', 'DUP_IMAGE_SIMILAR', 'POSSIBLE_SAME_PAYMENT'];
export const RECHECK_FLAGS: readonly FlagCode[] = ['UNREADABLE_PART', 'LOW_CONF_FIELD', 'AMOUNT_MISSING', 'BILL_TOTAL_MISSING'];
/** Critical flags that hold an entry for correction (every critical flag that is not Review or Recheck). */
export const CORRECTION_FLAGS: readonly FlagCode[] = (Object.keys(FLAG_META) as FlagCode[])
  .filter((f) => FLAG_META[f].severity === 'critical' && !REVIEW_FLAGS.includes(f) && !RECHECK_FLAGS.includes(f));

export function holdKind(flags: readonly string[]): HoldKind | null {
  if (flags.some((f) => (REVIEW_FLAGS as readonly string[]).includes(f))) return 'review';
  if (flags.some((f) => (RECHECK_FLAGS as readonly string[]).includes(f))) return 'recheck';
  if (flags.some((f) => (CORRECTION_FLAGS as readonly string[]).includes(f))) return 'correction';
  return null;
}

/** The exact issue(s) holding an entry, in words: what must be read again or corrected. */
export function holdReason(flags: readonly string[]): string {
  const kind = holdKind(flags);
  const set = kind === 'recheck' ? RECHECK_FLAGS : kind === 'correction' ? CORRECTION_FLAGS : REVIEW_FLAGS;
  return flags.filter((f) => (set as readonly string[]).includes(f)).map((f) => FLAG_META[f as FlagCode].label).join('; ');
}

/** Sec. 40A(3): a cash payment above ₹10,000 to one person in a day is not allowed as a cost. */
export const CASH_LIMIT_PAISE = 10_000_00;

export const LOW_CONF_THRESHOLD = 0.85;
export const MAX_FUTURE_MS = 10 * 60_000;
export const STALE_MS = 45 * 86_400_000;
export const VPA_RE = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;

/** Human text for a flag on a specific transaction, e.g. "UTR has 11 digits". */
export function describeFlag(code: string, n?: Partial<Normalized> | null): string {
  if (code === 'UTR_FORMAT' && n?.utrRaw) {
    const digits = n.utrRaw.replace(/\D/g, '').length;
    return /^\d+$/.test(n.utrRaw) ? `UTR has ${digits} digits` : 'UTR contains letters';
  }
  if (code === 'AMOUNT_RANGE' && n?.amountPaise != null)
    return n.amountPaise <= 0 ? 'Amount is zero or negative' : `Amount ${formatInr(n.amountPaise)} exceeds the firm maximum`;
  if (code === 'STATUS_NOT_SUCCESS' && n?.txnStatus) return `Status shows ${n.txnStatus}`;
  if (code === 'LOOKS_LIKE_REQUEST') return 'This sounds like money still to be paid or received. Save it only if it has already happened';
  if (code === 'DATE_GUESSED') return 'The date was not clear. Please check it';
  return FLAG_META[code as FlagCode]?.label ?? code;
}

export interface ValidationResult {
  flags: string[];
  critical: string[];
  warnings: string[];
}

export function validate(
  n: Normalized,
  ctx: { messageTs: Date; maxAmountPaise: number; issues: string[] },
): ValidationResult {
  const flags = new Set<FlagCode>();
  if (n.amountPaise == null) flags.add('AMOUNT_MISSING');
  else if (n.amountPaise <= 0 || n.amountPaise > ctx.maxAmountPaise) flags.add('AMOUNT_RANGE');

  // A bank app's transfer with no UPI id on either side carries the bank's own reference, not a 12-digit UPI one.
  const bankRef = n.provider === 'bank_app' && !n.payerVpa && !n.payeeVpa && isBankTransferRef(n.utrRaw);
  if (n.utrRaw && !n.utr && !bankRef) flags.add('UTR_FORMAT');
  if (!n.utr && !n.upiTxnId) flags.add('UTR_MISSING');

  // The message time is only a placeholder: never a verified date (held until the date is confirmed).
  if (n.txnAtFromMessage) { flags.add('DATE_MISSING'); flags.add('DATE_FROM_MESSAGE'); }
  else {
    const t = n.txnAt.getTime(), m = ctx.messageTs.getTime();
    if (t > m + MAX_FUTURE_MS) flags.add('DATE_FUTURE');
    if (t < m - STALE_MS) flags.add('DATE_STALE');
  }

  if (n.txnStatus !== 'success') flags.add('STATUS_NOT_SUCCESS');

  const fc = n.fieldConfidence;
  const low =
    fc.amount < LOW_CONF_THRESHOLD ||
    fc.txn_status < LOW_CONF_THRESHOLD ||
    (n.utrRaw != null && fc.utr < LOW_CONF_THRESHOLD) ||
    (!n.txnAtFromMessage && fc.txn_datetime < LOW_CONF_THRESHOLD);
  // A blurred photo waits for a person however sure the reading claims to be.
  if (low || ctx.issues.includes('blurry')) flags.add('LOW_CONF_FIELD');

  // Apps mask the start of a UPI ID (••••samy@okaxis, ****samy@ybl): the hidden part is not malformed.
  for (const v of [n.payerVpa, n.payeeVpa]) if (v && !VPA_RE.test(v.trim().replace(/^[•·∙●*xX.\s]+(?=[a-zA-Z0-9]*[a-zA-Z0-9.\-_]*@)/, 'xx'))) flags.add('VPA_FORMAT');
  if (ctx.issues.includes('multiple_transactions')) flags.add('MULTI_TXN');
  if (ctx.issues.includes('edited_suspected')) flags.add('EDIT_SUSPECTED');

  const all = [...flags];
  return {
    flags: all,
    critical: all.filter((f) => FLAG_META[f].severity === 'critical'),
    warnings: all.filter((f) => FLAG_META[f].severity === 'warning'),
  };
}

/** Default AMOUNT_RANGE ceiling for bills when the caller does not pass the firm maximum (₹1 crore). */
export const DEFAULT_MAX_AMOUNT_PAISE = 10_00_000_00;

/**
 * §5.5 bill rules. Codes: BILL_TOTAL_MISSING / MULTI_TOTAL / AMOUNT_RANGE / DATE_MISSING (warning) / DATE_FUTURE /
 * LOW_CONF_FIELD. UTR_MISSING, UTR_FORMAT and STATUS_NOT_SUCCESS never apply to bills. `fieldConfidence` is the
 * extraction's field_confidence (for bills: amount = total, txn_datetime = bill date). DATE_FUTURE is relative to
 * `opts.now` (pass the message time; default now). Pair with `decideReview` + `billOverallConfidence` for the
 * same auto-approve threshold as screenshots.
 */
export function validateBill(
  b: NormalizedBill,
  fieldConfidence: Record<string, number>,
  overallConfidence: number,
  opts: { now?: Date; maxAmountPaise?: number; issues?: string[] } = {},
): ValidationResult {
  const flags = new Set<FlagCode>();
  const max = opts.maxAmountPaise ?? DEFAULT_MAX_AMOUNT_PAISE;
  if (b.multiTotal) flags.add('MULTI_TOTAL');
  else if (b.amountPaise == null) flags.add('BILL_TOTAL_MISSING');
  if (b.amountPaise != null && (b.amountPaise <= 0 || b.amountPaise > max)) flags.add('AMOUNT_RANGE');

  if (b.dateFromMessage || !b.txnAt) { flags.add('DATE_MISSING'); flags.add('DATE_FROM_MESSAGE'); }
  else if (b.txnAt.getTime() > (opts.now ?? new Date()).getTime() + MAX_FUTURE_MS) flags.add('DATE_FUTURE');

  const low =
    (b.amountPaise != null && (fieldConfidence.amount ?? 0) < LOW_CONF_THRESHOLD) ||
    (!b.dateFromMessage && (fieldConfidence.txn_datetime ?? 0) < LOW_CONF_THRESHOLD) ||
    (b.amountPaise != null && overallConfidence < LOW_CONF_THRESHOLD);
  // A blurred photo waits for a person however sure the reading claims to be; so does a photo of two bills.
  if (low || opts.issues?.includes('blurry')) flags.add('LOW_CONF_FIELD');
  if (opts.issues?.includes('multiple_transactions')) flags.add('MULTI_TXN');
  if (opts.issues?.includes('edited_suspected')) flags.add('EDIT_SUSPECTED');
  if (b.handwritten) flags.add('HANDWRITTEN');
  if (b.direction === 'outflow' && b.payMode === 'cash' && (b.amountPaise ?? 0) > CASH_LIMIT_PAISE) flags.add('CASH_OVER_LIMIT');

  const all = [...flags];
  return {
    flags: all,
    critical: all.filter((f) => FLAG_META[f].severity === 'critical'),
    warnings: all.filter((f) => FLAG_META[f].severity === 'warning'),
  };
}

export function decideReview(p: {
  critical: string[];
  overallConfidence: number;
  threshold: number;
}): 'auto_approved' | 'needs_review' {
  return p.critical.length === 0 && p.overallConfidence >= p.threshold ? 'auto_approved' : 'needs_review';
}
