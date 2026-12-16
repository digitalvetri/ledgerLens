/** UTR = the 12-digit UPI reference number (RRN). */

export function normalizeUtr(input: string | null | undefined): string | null {
  if (input == null) return null;
  const s = String(input).normalize('NFKC').replace(/[\s\-–.]/g, '').trim();
  return s ? s : null;
}

export function isValidUtr(s: string | null | undefined): boolean {
  return typeof s === 'string' && /^\d{12}$/.test(s);
}

/**
 * A bank's own reference for a NEFT / RTGS / IMPS transfer ("SBIN525123456789", "HDFCR52026110312345678"): it starts
 * with letters and is mostly digits. Never 12 plain digits, so it is not a UPI UTR and is kept as the transaction ID.
 */
export function isBankTransferRef(s: string | null | undefined): boolean {
  return typeof s === 'string' && /^[a-z][a-z0-9]{9,21}$/i.test(s) && (s.match(/\d/g) ?? []).length >= 8;
}

/** "330112345678" → "3301 1234 5678" (display only; copy the raw digits). */
export function formatUtr(utr: string | null | undefined): string {
  if (!utr) return '';
  return utr.replace(/(\d{4})(?=\d)/g, '$1 ');
}

/**
 * Pulls the UPI UTR out of a bank statement narration. Only narrations with a UPI marker yield a UTR —
 * IMPS/NEFT/RTGS references (12-digit RRNs, alphanumeric UTRs) are deliberately ignored so they never
 * create a false exact match. Within a UPI narration the first standalone 12-digit token wins; IFSC codes,
 * masked accounts and VPAs are never pure 12-digit tokens.
 *
 *   HDFC   UPI-RAVI TEXTILES-ravi@okhdfc-HDFC0001234-330112345678-INV 2231
 *   SBI    TO TRANSFER-UPI/DR/330112345678/KUMAR YARNS/ICIC/kumaryarns@okicici/Payment
 *   ICICI  UPI/330112345678/Inv 2231/kumaryarns@okicici/ICICI Bank
 *   Axis   UPI/P2A/330112345678/KUMAR YARNS/ICICI Bank
 *   Kotak  UPI/KUMAR YARNS/330112345678/Inv 2231
 */
export function extractUtrFromNarration(narration: string | null | undefined): string | null {
  if (!narration) return null;
  const s = String(narration).normalize('NFKC');
  if (!/\bUPI\b|UPI[/:-]/i.test(s)) return null;
  for (const tok of s.split(/[/:\s|,;()_-]+/)) if (/^\d{12}$/.test(tok)) return tok;
  return null;
}
