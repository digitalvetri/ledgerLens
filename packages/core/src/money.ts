/**
 * Money is always integer paise. Parsing is string/integer arithmetic only — never floats.
 */

const CURRENCY_TOKENS = /(₹|\binr\b|\brs\.?|\brupees?\b)/gi;
const INDIAN_GROUPED = /^\d{1,2}(?:,\d{2})*,\d{3}$/; // 1,23,456 · 12,34,56,789
const WESTERN_GROUPED = /^\d{1,3}(?:,\d{3})+$/; // 1,234,567
const PLAIN = /^\d+$/;

/**
 * "₹1,23,456.50" → 12345650. Handles ₹ / Rs / Rs. / INR / "rupees", Indian and western digit grouping,
 * 0–2 decimals, trailing "/-", surrounding whitespace, and a leading +/- sign (sign kept; range checks
 * belong to the validator). Returns null for anything that is not exactly one well-formed amount.
 */
export function parseInrToPaise(input: string | null | undefined): number | null {
  if (input == null) return null;
  let s = String(input)
    .normalize('NFKC')
    .replace(/[\u00a0\u2009\u202f]/g, ' ')
    .trim();
  if (!s) return null;
  s = s.replace(/\/-\s*$/, '').replace(CURRENCY_TOKENS, ' ').trim();
  let sign = 1;
  const signMatch = /^([+-])\s*/.exec(s);
  if (signMatch) {
    if (signMatch[1] === '-') sign = -1;
    s = s.slice(signMatch[0].length);
  }
  if (/[\d,.]\s+[\d,.]/.test(s)) return null; // two numbers, e.g. "100 200"
  s = s.replace(/\s+/g, '');
  if (!s) return null;

  const m = /^([\d,]+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const intPart = m[1]!;
  const decPart = m[2] ?? '';
  if (intPart.includes(',') && !INDIAN_GROUPED.test(intPart) && !WESTERN_GROUPED.test(intPart)) return null;
  const digits = intPart.replace(/,/g, '');
  if (!PLAIN.test(digits)) return null;
  if (digits.length > 13) return null; // > ₹99,99,99,99,99,999 — not a UPI amount

  const paise = Number(digits) * 100 + Number(decPart.padEnd(2, '0') || '0');
  if (!Number.isSafeInteger(paise)) return null;
  return sign * paise;
}

const inr = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** 12345650 → "₹1,23,456.50" */
export function formatInr(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  // Format integer rupees and paise separately so huge values never lose precision.
  const rupees = Math.trunc(abs / 100);
  const rem = abs % 100;
  const head = inr.format(rupees).replace(/\.00$/, '');
  return `${neg ? '-' : ''}${head}.${String(rem).padStart(2, '0')}`;
}

/** For numeric spreadsheet cells only (display formatting is done by the cell format). */
export function paiseToRupeesNumber(paise: number): number {
  return paise / 100;
}
