/**
 * The rules applied to one AI read, after the AI has answered: normalise, validate, overall confidence. Pure (no
 * database, no AI), so extract.ts and the free replay check (scripts/replay-check.ts) run exactly the same rules.
 * Context checks that need the database (near-duplicate photos, caption, merge) stay in extract.ts.
 */
import {
  billOverallConfidence,
  decideReview,
  normalizeBill,
  normalizeExtraction,
  validate,
  validateBill,
  type BillRaw,
  type ExtractionRaw,
  type Normalized,
  type NormalizedBill,
} from '@ledgerlens/core';

export interface JudgeCtx {
  messageTs: Date;
  tz: string;
  maxAmountPaise: number;
  clientName?: string | null;
  clientGstin?: string | null;
}

export interface JudgedBill { kind: 'bill'; b: NormalizedBill; overall: number; flags: string[]; critical: string[]; warnings: string[] }
export interface JudgedPayment { kind: 'payment'; n: Normalized; flags: string[]; critical: string[]; warnings: string[] }

/** A bill read (or a file a person said is a bill: the AI's amount is its total). */
export function judgeBill(raw: ExtractionRaw, ctx: JudgeCtx): JudgedBill {
  const billIn: BillRaw = raw.bill ?? { merchant_name: null, merchant_gstin: null, buyer_name: null, buyer_gstin: null, taxable_value: null, cgst: null, sgst: null, igst: null, bill_no: null, bill_date: null, total_amount: raw.amount ?? null, totals_seen: [], pay_mode_printed: null, card_last4: null, upi_ref: null, handwritten: false };
  const b = normalizeBill(billIn, { messageTs: ctx.messageTs, tz: ctx.tz, clientName: ctx.clientName ?? null, clientGstin: ctx.clientGstin ?? null });
  const fc = (raw.field_confidence ?? {}) as Record<string, number>;
  const overall = billOverallConfidence(b, fc);
  const v = validateBill(b, fc, overall, { maxAmountPaise: ctx.maxAmountPaise, issues: raw.issues ?? [] });
  return { kind: 'bill', b, overall, flags: v.flags, critical: v.critical, warnings: v.warnings };
}

/** A payment screenshot read. */
export function judgePayment(raw: ExtractionRaw, ctx: JudgeCtx): JudgedPayment {
  const n = normalizeExtraction(raw, { messageTs: ctx.messageTs, tz: ctx.tz });
  const v = validate(n, { messageTs: ctx.messageTs, maxAmountPaise: ctx.maxAmountPaise, issues: raw.issues ?? [] });
  return { kind: 'payment', n, flags: v.flags, critical: v.critical, warnings: v.warnings };
}

export const judgedConfidence = (a: JudgedBill | JudgedPayment) => (a.kind === 'bill' ? a.overall : a.n.overallConfidence);

/** The auto-approve gate: no critical flag and confidence at or over the firm's level. */
export const judgedPasses = (a: { critical: string[] } & (JudgedBill | JudgedPayment), threshold: number) =>
  decideReview({ critical: a.critical, overallConfidence: judgedConfidence(a), threshold }) === 'auto_approved';
