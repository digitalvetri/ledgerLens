import { parseInrToPaise } from '../money';
import { parseUpiDate } from '../dates';
import { normalizeUtr, isValidUtr } from '../utr';
import type { ExtractionRaw } from './schema';

export type Provider = ExtractionRaw['provider'];
export type TxnStatus = ExtractionRaw['txn_status'];
export type Direction = 'outflow' | 'inflow' | 'unknown';

export interface Normalized {
  amountPaise: number | null;
  txnAt: Date;
  /** true when no parseable date was on the screenshot and message_ts was used instead */
  txnAtFromMessage: boolean;
  utr: string | null;
  /** what the model read in the UTR field (normalized spacing), kept so UTR_FORMAT can be flagged */
  utrRaw: string | null;
  upiTxnId: string | null;
  provider: Provider;
  txnStatus: TxnStatus;
  payerName: string | null;
  payerVpa: string | null;
  payerAccountMasked: string | null;
  payerBank: string | null;
  payeeName: string | null;
  payeeVpa: string | null;
  payeeAccountMasked: string | null;
  payeeBank: string | null;
  remarks: string | null;
  direction: Direction;
  fieldConfidence: ExtractionRaw['field_confidence'];
  /**
   * min(amount, utr, txn_datetime, txn_status) confidences — the weakest critical field decides.
   * utr/txn_datetime only count when the field was read (an absent field is handled by UTR_MISSING/DATE_MISSING).
   */
  overallConfidence: number;
}

/** All parsing happens here, never in the model. */
export function normalizeExtraction(raw: ExtractionRaw, ctx: { messageTs: Date; tz: string }): Normalized {
  const amountPaise = parseInrToPaise(raw.amount);
  const parsed = parseUpiDate(raw.txn_datetime, ctx.tz, ctx.messageTs);
  const utrRaw = normalizeUtr(raw.utr);
  let utr: string | null = null;
  let upiTxnId = raw.upi_txn_id;
  if (utrRaw && isValidUtr(utrRaw)) utr = utrRaw;
  else if (utrRaw && /[a-z]/i.test(utrRaw) && !upiTxnId) upiTxnId = utrRaw;

  const fc = raw.field_confidence;
  const crit = [fc.amount, fc.txn_status];
  if (utrRaw) crit.push(fc.utr);
  if (parsed) crit.push(fc.txn_datetime);

  return {
    amountPaise,
    txnAt: parsed ?? ctx.messageTs,
    txnAtFromMessage: !parsed,
    utr,
    utrRaw,
    upiTxnId,
    provider: raw.provider,
    txnStatus: raw.txn_status,
    payerName: raw.payer.name,
    payerVpa: raw.payer.vpa,
    payerAccountMasked: raw.payer.account_masked,
    payerBank: raw.payer.bank,
    payeeName: raw.payee.name,
    payeeVpa: raw.payee.vpa,
    payeeAccountMasked: raw.payee.account_masked,
    payeeBank: raw.payee.bank,
    remarks: raw.remarks,
    direction:
      raw.screenshot_perspective === 'sender' ? 'outflow' : raw.screenshot_perspective === 'receiver' ? 'inflow' : 'unknown',
    fieldConfidence: fc,
    overallConfidence: Math.round(Math.min(...crit) * 1000) / 1000,
  };
}
