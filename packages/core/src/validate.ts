import type { Normalized } from './extraction/normalize';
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
  STATUS_NOT_SUCCESS: 'STATUS_NOT_SUCCESS',
  LOW_CONF_FIELD: 'LOW_CONF_FIELD',
  VPA_FORMAT: 'VPA_FORMAT',
  MULTI_TXN: 'MULTI_TXN',
  EDIT_SUSPECTED: 'EDIT_SUSPECTED',
  DUP_UTR: 'DUP_UTR',
  DUP_IMAGE: 'DUP_IMAGE',
  DUP_IMAGE_SIMILAR: 'DUP_IMAGE_SIMILAR',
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
  DATE_MISSING: { severity: 'warning', label: 'No date on screenshot — message time used' },
  STATUS_NOT_SUCCESS: { severity: 'critical', label: 'Payment not shown as successful' },
  LOW_CONF_FIELD: { severity: 'critical', label: 'A key field is hard to read' },
  VPA_FORMAT: { severity: 'warning', label: 'UPI ID looks malformed' },
  MULTI_TXN: { severity: 'critical', label: 'More than one transaction in the image' },
  EDIT_SUSPECTED: { severity: 'critical', label: 'Screenshot may be edited' },
  DUP_UTR: { severity: 'duplicate', label: 'UTR already recorded' },
  DUP_IMAGE: { severity: 'duplicate', label: 'Same image already received' },
  DUP_IMAGE_SIMILAR: { severity: 'critical', label: 'Looks like an image already received' },
};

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

  if (n.utrRaw && !n.utr) flags.add('UTR_FORMAT');
  if (!n.utr && !n.upiTxnId) flags.add('UTR_MISSING');

  if (n.txnAtFromMessage) flags.add('DATE_MISSING');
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
  if (low) flags.add('LOW_CONF_FIELD');

  for (const v of [n.payerVpa, n.payeeVpa]) if (v && !VPA_RE.test(v)) flags.add('VPA_FORMAT');
  if (ctx.issues.includes('multiple_transactions')) flags.add('MULTI_TXN');
  if (ctx.issues.includes('edited_suspected')) flags.add('EDIT_SUSPECTED');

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
