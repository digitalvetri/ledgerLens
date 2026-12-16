/**
 * Who a bank line names and what it was for, whatever order the bank prints them in: NEFT / RTGS / IMPS / UPI lines,
 * transfers within the bank, and cheques deposited. A narration is cut at its separators; what is the bank's own (channel,
 * IFSC, account and reference numbers, bank names, the client's own name) is left out, and what remains is the other
 * side's name and the words about the payment. Nothing is guessed: no name left → null.
 */
import { EXPENSE_HEAD_WORDS, moreHeadOf } from './expense-heads';
import { businessNameMatches } from './extraction/bill';

export interface NarrationParts { party: string | null; purpose: string; /** every piece that could be a name, as printed */ names: string[] }

const CHANNEL = /^(upi|neft|rtgs|imps|ach|nach|ecs|tpt|ft|ib|mb|inb|onl|online|net ?banking|netbank.*|mobile|mob|p2a|p2m|p2p|dr|cr|to|by|from|trf|tfr|transfer|fund transfer|self|txn|ref( no)?|utr|chq|cheque|clg|cts|inward|outward|mum|pay(ment)? to account|service branch|sbin|hdfc|icic|utib|kkbk|cnrb|ioba|cius|pnb|punb|barb|ubin|idib|yesb|indb|ciub|sibl|fdrl|kvbl|tmbl|idfb|ibkl|bkid|mahb|cbin|ucba|psib|dcbl|ratn|esfb|ausf|airp|pytm|dlxb|lavb|jaka|karb|hsbc|scbl|citi|dbss|usfb|ujvn|bdbl)$/i;
const BANKISH = /\bbank\b|\bservice branch\b|\bchq\s*(dep|paid|ret)|\bcts\b|\bcl(g|earing)\d*\b|^cheque (deposit|return)|@|\*{3,}|x{4,}\d*/i;
const IFSC = /^[a-z]{4}0[a-z0-9]{6}$/i;
const ABOUT = new Set([
  'bill', 'bills', 'invoice', 'inv', 'payment', 'payments', 'pay', 'paid', 'amt', 'amount', 'part', 'full', 'balance', 'bal', 'advance', 'adv', 'final', 'settlement', 'ac', 'a/c', 'on', 'account',
  'for', 'of', 'the', 'and', 'no', 'charges', 'charge', 'chrge', 'chrged', 'chgs', 'fee', 'fees', 'tax', 'gst', 'tds', 'returns', 'return', 'challan', 'godown', 'office', 'shop', 'house', 'monthly', 'month',
  'audit', 'auditor', 'auditing', 'purchase', 'sale', 'sales', 'goods', 'material', 'materials', 'service', 'services', 'phone', 'from', 'upi', 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
]);
const words = (s: string) => s.toLowerCase().replace(/[^a-z/\s]/g, ' ').split(/\s+/).filter(Boolean);
const isAbout = (s: string) => { const w = words(s); return w.length > 0 && w.every((x) => ABOUT.has(x) || !!EXPENSE_HEAD_WORDS[x] || !!moreHeadOf([x])); };

export function narrationParts(narration: string | null | undefined, ownName?: string | null): NarrationParts {
  const n = (narration ?? '').replace(/\s+/g, ' ').trim();
  const said: string[] = [];
  for (const raw of n.split(/\s*[-/|:]+\s*/)) {
    let s = raw.trim();
    if (BANKISH.test(s)) continue;
    // "BY ONL NEFT RAVI KUMAR" → "RAVI KUMAR"; "TO ONL UPI" → nothing.
    for (let w = s.split(' '); w.length > 1 && CHANNEL.test(w[0]!); w = s.split(' ')) s = w.slice(1).join(' ');
    const bare = s.replace(/\s+(dr|cr)$/i, '');
    if (!/[a-z]/i.test(s) || CHANNEL.test(s) || IFSC.test(s)) continue;
    if (/\d{4,}/.test(s) && !/\s/.test(s)) continue; // a reference number
    if (/^(neft|rtgs|imps|upi)\s+(dr|cr)$/i.test(s)) continue;
    if (ownName && (businessNameMatches(bare, ownName) || (bare.length >= 4 && ownName.toLowerCase().startsWith(bare.toLowerCase())))) continue;
    said.push(s);
  }
  const names = said.filter((s) => !isAbout(s));
  // A transfer inside the bank prints the remark first and the other account's holder last; every other line, the name first.
  const party = (/^\W*\d{6,}\s*-\s*tpt\b/i.test(n) ? (names.at(-1) === said.at(-1) ? names.at(-1) : undefined) : names[0]) ?? null;
  return { party: party && party.replace(/[^a-z]/gi, '').length >= 3 ? party : null, purpose: said.filter((s) => s !== party).join(' '), names };
}

/** The expense a payment's own words name ("TRANSPORT CHARGES", "AUDITOR FEES", "GODOWN RENT"), or null. */
export function purposeHead(purpose: string): { name: string; under: string } | null {
  const w = words(purpose);
  if (!w.length || w.some((x) => ['advance', 'loan', 'deposit', 'refund', 'emi'].includes(x))) return null;
  const known = w.map((x) => EXPENSE_HEAD_WORDS[x]).find((h) => h?.under === 'Indirect Expenses');
  if (known) return known;
  if (w.some((x) => /^audit(or|ors|ing)?$/.test(x))) return { name: 'Audit Fees', under: 'Indirect Expenses' };
  return moreHeadOf(w);
}

/** The payment says it settles a bill ("BILL PAYMENT", "INVOICE 22 PAID"). */
export const paysBill = (purpose: string): boolean => /\b(bills?|invoices?|inv)\b/i.test(purpose);
/** A deposited cheque that came back unpaid. */
export const isChequeReturn = (narration: string | null | undefined): boolean => /\b(chq|cheque)\b.{0,12}\b(ret|rtn|return(ed)?|bounced?|unpaid|dishonou?red)\b/i.test(narration ?? '') && !/\b(charges?|chrgs?|chgs?|fees?)\b/i.test(narration ?? '');

// ── which of the known names a printed name is ───────────────────────────
const LEGAL = new Set(['m', 'ms', 'messrs', 'the', 'and', 'pvt', 'private', 'ltd', 'limited', 'llp', 'll', 'co', 'company', 'inc']);
const TRADE = new Set(['trader', 'trade', 'trading', 'enterprise', 'agency', 'agencie', 'store', 'stores', 'mart', 'house', 'shop', 'corporation', 'corp', 'industrie', 'industry', 'distributor', 'supplier', 'tile', 'granite', 'marble', 'ceramic', 'sanitary', 'ware', 'stone', 'textile', 'steel', 'hardware', 'electrical', 'electronic', 'paint', 'cement', 'timber', 'glas', 'plywood', 'furniture', 'food', 'medical', 'pharma', 'motor', 'auto', 'garment', 'silk', 'mill', 'bro', 'brother', 'son', 'service', 'work', 'product', 'sri']);
const tokensOf = (s: string) => s.normalize('NFKC').toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean)
  .map((t) => (/^(sri|shri|shree|sree)$/.test(t) ? 'sri' : t)).filter((t) => !LEGAL.has(t)).map((t) => (t.length > 3 ? t.replace(/s$/, '') : t));
const joined = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^(shri|shree|sree)/, 'sri').replace(/and/g, '').replace(/(privatelimited|pvtltd|limited|ltd|llp|ll)$/, '').replace(/s$/, '');

/**
 * The one known name a bank line / document names. The same letters win ("SRIPOOJAYARNS" = "Sri Pooja Yarns"); else the
 * words that tell businesses apart must agree, not only the trade's own words ("Covai Granites and Tiles" is not "Kaveri
 * Granites & Tiles"). Null when none, or when two fit equally.
 */
export function pickKnownName(name: string | null | undefined, known: readonly string[]): string | null {
  if (!name) return null;
  const list = [...new Set(known)];
  const same = list.filter((k) => k.toLowerCase().trim() === name.toLowerCase().trim());
  if (same.length) return same[0]!;
  const j = joined(name);
  const letters = j.length >= 3 ? list.filter((k) => joined(k) === j) : [];
  if (letters.length) return letters.length === 1 ? letters[0]! : null;
  const a = tokensOf(name), da = a.filter((t) => !TRADE.has(t));
  const fits = list.filter((k) => {
    const b = tokensOf(k), db = b.filter((t) => !TRADE.has(t));
    const [s, l] = a.length <= b.length ? [a, b] : [b, a];
    if (s.length >= 3 && s.every((t, i) => l[i] === t)) return true; // cut short by the bank
    if (!da.length || !db.length) return false;
    const shared = da.filter((t) => db.includes(t)).length;
    if (shared === da.length && shared === db.length) { const ga = a.filter((t) => TRADE.has(t) && t !== 'sri'), gb = b.filter((t) => TRADE.has(t) && t !== 'sri'); return ga.every((t) => gb.includes(t)) || gb.every((t) => ga.includes(t)); }
    return businessNameMatches(name, k) && shared / Math.max(da.length, db.length) >= 0.6;
  });
  return fits.length === 1 ? fits[0]! : null;
}
