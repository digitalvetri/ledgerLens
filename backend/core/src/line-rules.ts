/**
 * Pure narration rules for bank statement lines (no I/O, safe in the browser): lines that need no proof, and lines
 * that move money between the bank and the client's cash in hand.
 */

/** Narration keywords for lines that never need a proof (shown, but excluded from "missing proof"). */
const IGNORE_RULES: { reason: string; re: RegExp }[] = [
  { reason: 'sms_charge', re: /\bsms\b.*\b(chg|charge|charges|alert)s?\b|\bsms\s*chrg/i },
  { reason: 'gst_on_charges', re: /\b(gst|igst|cgst|sgst)\b.*\b(chg|charge|charges|fee)s?\b|\b(chg|charges?)\b.*\bgst\b/i },
  { reason: 'interest', re: /\b(int\.?\s*(pd|paid|cr|credit)|interest|int\s+on\s+sb|sb\s*int)\b/i },
  { reason: 'bank_charge', re: /\b(chg|chgs|charges?|fee|fees|amc|min\s*bal|non\s*maint|penal|debit\s*card\s*(annual|fee)|atm\s*(chg|fee)|cheque\s*book|chq\s*bk)\b/i },
];
/**
 * Money sent to someone (NEFT / RTGS / IMPS / UPI / third-party transfer naming the payee's bank or account): "charges"
 * or "fees" there are what the payment was for ("…-TRANSPORT CHARGES", "…-AUDITOR FEES"), not the bank's own charge.
 */
const SENT_TO_SOMEONE = /^\s*(neft|rtgs|imps)\s*(dr|cr)?\s*[-/ ]\s*[a-z]{4}0[a-z0-9]{6}\b|^\s*\d{6,}\s*-\s*tpt\s*-|^\s*(neft|rtgs)\s+dr\s*-|^\s*imps-\d{9,}-/i;
export const isSentToSomeone = (narration: string): boolean => SENT_TO_SOMEONE.test(narration);

export function ignoreReasonFor(narration: string): string | null {
  for (const r of IGNORE_RULES) if (r.re.test(narration)) return r.reason !== 'interest' && isSentToSomeone(narration) ? null : r.reason;
  return null;
}

const CASH_WITHDRAWAL = /\b(atm\s*(wdl|wd|wdr|withdrawal|cash|cw)|nfs\s*(wdl|cash|cw)|cash\s*(wdl|wd|w\/d|wdr|withdrawal|withdrawn|paid|chq)|self\s*(chq|cheque)|chq\s*paid\s*(to\s*)?self|(chq|cheque)\s*(wdl|wd|withdrawal)\s*(by\s*)?self|(wdl|withdrawal)\s*(by\s*)?self|self\s*(wdl|withdrawal)|cash\s*to\s*self|awb|nwd|cwdr)\b/i;
const CASH_DEPOSIT = /\b(cash\s*(dep|deposit|deposited|cr|recd|received)|by\s*cash|cdm|bna|cash\s*machine\s*dep)\b/i;
/**
 * A bank line that moves money between the bank and the client's cash in hand: an ATM / counter withdrawal (money
 * out of the bank → cash in) or a cash deposit (cash out → money into the bank). Charges are not transfers.
 */
export function cashTransferKind(l: { narration: string; debitPaise: number; creditPaise: number }): 'withdrawal' | 'deposit' | null {
  if (ignoreReasonFor(l.narration)) return null;
  if (l.debitPaise > 0 && CASH_WITHDRAWAL.test(l.narration)) return 'withdrawal';
  if (l.creditPaise > 0 && CASH_DEPOSIT.test(l.narration)) return 'deposit';
  return null;
}

