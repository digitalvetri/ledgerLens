/**
 * Rule-based parser for typed WhatsApp entries ("petrol 500 cash", "recd 25000 from kovai traders neft").
 * Master prompt §5.2. Rules only — no AI. Pure: no DB, no I/O. Money is integer paise.
 * Anything uncertain is flagged so it lands in Review instead of being auto-approved.
 */
import { withoutRoles } from './party-words';
import { isOnlyCost } from './cost-phrases';
import { NOT_HAPPENED } from './tanglish';
import { isPlaceTo, plainWords, withoutOwnAccount } from './message-words';
import { findBankInText } from './books';
import { DEFAULT_TZ, localDayNumber, wallClockToDate } from './dates';
import { parseInrToPaise } from './money';

export type TextMode = 'cash' | 'upi' | 'card' | 'bank' | 'unknown';
export interface TextRules {
  inflow: string[];
  outflow: string[];
}

export const DEFAULT_TEXT_RULES: TextRules = {
  inflow: [
    'received', 'receive', 'recd', 'rcvd', 'recvd', 'rec', 'got', 'credit', 'credited', 'cr', 'from', 'collected',
    'collection', 'income', 'vandhuchu', 'vanthuchu', 'vandhathu', 'vanthathu', 'vandhudhu', 'vanthudhu', 'vandhuruku',
    'vanthuruku', 'vasool', 'varavu',
  ],
  outflow: [
    'paid', 'spent', 'spend', 'sent', 'send', 'to', 'debit', 'debited', 'dr', 'kuduthen', 'koduthen',
    'kuduthachu', 'koduthachu', 'kudutha', 'kodutha', 'anupunen', 'anupinen', 'anuppitten', 'anupiten', 'bill', 'gave',
    'given', 'selavu', 'katti', 'kattinen', 'kattunen', 'kattiyachu', 'purchase', 'purchased', 'bank charges', 'bought', 'expense', 'exp',
    'kuduthom', 'koduthom', 'kuduthathu', 'koduthathu', 'kuduthu', 'koduthu', 'kuduthiten', 'koduthiten', 'anupinom', 'anuppinom',
    'anuppinen', 'anuppiten', 'anupiachu', 'anuppiyachu', 'kattinom', 'pottom', 'potten', 'pottachu', 'ku', 'kku', 'ukku',
  ],
};

export interface TextEntry {
  isEntry: boolean;
  amountPaise: number | null;
  direction: 'inflow' | 'outflow';
  mode: TextMode;
  bankHint: { bankName: string | null; last4: string | null } | null;
  partyName: string | null;
  txnAt: Date;
  confidence: number;
  flags: string[];
}

const DAY_MS = 86_400_000;
const MAX_PAISE = 10_00_00_000 * 100; // ₹10 crore

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11,
  november: 11, dec: 12, december: 12,
};

const TODAY_WORDS = ['today', 'innaiku', 'inniki', 'innaikku', 'indru'];
const YESTERDAY_WORDS = ['yesterday', 'yday', 'yest', 'ninnaiku', 'nethu', 'nethiku', 'nethiki', 'nethikku', 'neththu'];

const MODE_PATTERNS: [TextMode, RegExp][] = [
  ['cash', /(?<![a-z])(cash|kaasu|rokkam)(?![a-z])/],
  ['upi', /(?<![a-z])(g\s?-?pay|google\s+pay|phone\s?pe|paytm|upi|bhim)(?![a-z])/],
  ['card', /(?<![a-z])(card|pos|swipe|swiped)(?![a-z])/],
  ['bank', /(?<![a-z])(neft|rtgs|imps|bank|transfer|transferred|trf|chq|cheque|check)(?![a-z])/],
];
const MODE_WORDS = new Set([
  'cash', 'kaasu', 'rokkam', 'gpay', 'g-pay', 'g', 'google', 'phonepe', 'phone', 'pe', 'paytm', 'upi', 'bhim', 'card',
  'pos', 'swipe', 'swiped', 'neft', 'rtgs', 'imps', 'bank', 'transfer', 'transferred', 'trf', 'chq', 'cheque', 'check',
  'online', 'account', 'ac', 'a/c', 'acct',
]);
const BANK_WORDS = new Set([
  'sbi', 'hdfc', 'icici', 'axis', 'kotak', 'canara', 'iob', 'boi', 'pnb', 'bob', 'idbi', 'federal', 'kvb', 'tmb', 'cub',
  'indusind', 'idfc', 'ubi', 'baroda',
]);
const FILLER = new Set([
  'for', 'and', 'the', 'a', 'an', 'as', 'via', 'through', 'thru', 'by', 'on', 'at', 'in', 'ku', 'kku', 'ki', 'ke', 'kitta',
  'kitte', 'sir', 'bro', 'ji', 'anna', 'madam', 'mam', 'amount', 'amt', 'rs', 'inr', 'rupees', 'payment', 'no',
  'refund', 'excess', 'ok', 'please', 'pls', 'is', 'was', 'of', 'with', 'today', 'yesterday', 'advance', 'balance', 'bal', 'also', 'then',
  'against', 'previous', 'towards', 'toward', 'invoice', 'old', 'pending', 'settlement', 'due', 'full', 'part', 'final', 'tomorrow', 'irundhu', 'irunthu', 'irundu',
  'ah', 'la', 'le', 'um', 'da', 'ga', 'than', 'thaan', 'ippo', 'now',
]);
/** Words after which the next words are the party. */
const PARTY_TRIGGERS = new Set([
  'to', 'from', 'paid', 'sent', 'received', 'recd', 'rcvd', 'recvd', 'got', 'gave', 'given', 'kuduthen', 'koduthen',
  'kudutha', 'kodutha', 'anupunen', 'anupinen', 'collected',
]);
/** Tamil postpositions: "murugan ku" (to Murugan), "selvam kitta" (from/with Selvam). */
const POSTPOSITIONS = new Set(['ku', 'kku', 'ukku', 'kitta', 'kitte', 'kittae']);
const WEAK_DIRECTION = new Set(['to', 'from', 'ku', 'kku', 'ukku']);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

interface Ymd {
  y: number;
  m: number;
  d: number;
}

function ymdIn(tz: string, d: Date): Ymd {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' });
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(d)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return { y: p.year!, m: p.month!, d: p.day! };
}

function validYmd(y: number, m: number, d: number) {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

interface DateHit {
  kind: 'relative' | 'explicit';
  offsetDays?: number;
  y?: number;
  m?: number;
  d?: number;
}

interface AmountHit {
  paise: number;
  marked: boolean;
}

/** Replaces every regex match via `fn`; `fn` returns the replacement or null to keep the original text. */
function replaceAll(s: string, re: RegExp, fn: (m: RegExpExecArray) => string | null): string {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = g.exec(s))) {
    if (m[0] === '') {
      g.lastIndex++;
      continue;
    }
    const rep = fn(m);
    if (rep === null) continue;
    out += s.slice(last, m.index) + rep;
    last = m.index + m[0].length;
  }
  return out + s.slice(last);
}

const MULT: Record<string, number> = { k: 1_000, l: 1_00_000, lakh: 1_00_000, lakhs: 1_00_000, lac: 1_00_000, lacs: 1_00_000, cr: 1_00_00_000, crore: 1_00_00_000, crores: 1_00_00_000 };

const titleCase = (s: string) =>
  s
    .split(' ')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

export function parseTextEntry(
  body: string,
  messageTs: Date,
  rules?: Partial<TextRules>,
  tz: string = DEFAULT_TZ,
): TextEntry {
  const inflowWords = (rules?.inflow ?? DEFAULT_TEXT_RULES.inflow).map((w) => w.toLowerCase().trim()).filter(Boolean);
  const outflowWords = (rules?.outflow ?? DEFAULT_TEXT_RULES.outflow).map((w) => w.toLowerCase().trim()).filter(Boolean);
  const flags: string[] = [];

  let s = ` ${plainWords(String(body ?? ''))
    .replace(/[\u00a0\u2009\u202f\r\n\t]/g, ' ')} `;

  // ---- 1. account hints (xx1234, a/c 1234, ac no 1234, ending 1234) → last4
  let last4: string | null = null;
  const takeAcct = (digits: string) => {
    if (!last4 && digits.length >= 4) last4 = digits.slice(-4);
    return ' #acct# ';
  };
  s = replaceAll(s, /(?<![a-z\d])(?:x{2,}|\*{2,}|x\*+)\s*-?\s*(\d{3,6})(?!\d)/, (m) => takeAcct(m[1]!));
  s = replaceAll(
    s,
    /(?<![a-z\d])(?:a\/c\.?|ac|acc|acct|account)(?:\s*(?:no|num|number)\.?)?\s*[:#-]?\s*(?:x+|\*+)?\s*(\d{4,18})(?!\d)/,
    (m) => takeAcct(m[1]!),
  );
  s = replaceAll(s, /(?<![a-z])ending\s*(?:with\s*|in\s*)?(\d{4})(?!\d)/, (m) => takeAcct(m[1]!));

  // ---- 2. references, phone numbers, long digit runs (UTRs) — never amounts
  s = replaceAll(
    s,
    /(?<=(?<![a-z])(?:(?:utr|ref|rrn|txn|transaction|upi ref)(?:\s*(?:no|id|number))?|(?:chq|cheque|check)\s*(?:no|number|#))\.?\s*[:#.-]?\s*)\d{4,}/,
    () => ' #num# ',
  );
  s = replaceAll(s, /(?<![\d,.])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]\d{5}(?![\d,.])/, () => ' #num# ');
  s = replaceAll(s, /(?<![\d,.])\+?\d{10,}(?![\d,])/, () => ' #num# ');

  // "for bill 45" beside another figure: the bill's number, not a second amount.
  const billNo = /(?<=(?<![a-z])(?:for|against|towards)\s+(?:the\s+|your\s+|our\s+)?(?:bill|invoice|inv|order|po)\s*(?:no\.?|number|#)?\s*)\d{1,6}(?![\d,.]*\d|\s*(?:\/-|rs|rupees|k(?![a-z])|lakh))/;
  // One larger than every other figure may be the amount after all: that is asked.
  const others = [...s.replace(billNo, ' ').matchAll(/(?<![a-z\d,.#])\d[\d,]*/g)].map((m) => Number(m[0].replace(/,/g, '')));
  if (others.length && Number(billNo.exec(s)?.[0] ?? Infinity) < Math.max(...others)) s = replaceAll(s, billNo, () => ' #num# ');

  // "salary for 3 staff": how many, not how much, beside another figure.
  const count = /(?<![\d,.])\d{1,3}(?=\s*(?:staffs?|persons?|people|workers?|employees|labours?|labourers|boys|ladies|members?|days?|months?|nos?|pcs?|pieces?|kgs?|bags?|boxes|litres?|ltrs?|trips?)(?![a-z]))/;
  if (count.test(s) && /(?<![a-z\d,.#])\d[\d,.]*/.test(s.replace(count, ' '))) s = replaceAll(s, count, () => ' #num# ');

  // ---- 3. dates
  const ref = ymdIn(tz, messageTs);
  const dates: DateHit[] = [];
  const pushExplicit = (d: number, m: number, y: number | undefined): string | null => {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    dates.push({ kind: 'explicit', d, m, y });
    return ' #date# ';
  };
  const fullYear = (y: string) => (y.length <= 2 ? 2000 + Number(y) : Number(y));
  // 12-11-2026, 12/11/26, 12.11.2026
  s = replaceAll(s, /(?<![\d.,/])(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})(?![\d/.-])/, (m) =>
    pushExplicit(+m[1]!, +m[3]!, fullYear(m[4]!)),
  );
  // 2026-11-12
  s = replaceAll(s, /(?<![\d.,/])(20\d{2})-(\d{1,2})-(\d{1,2})(?![\d-])/, (m) => pushExplicit(+m[3]!, +m[2]!, +m[1]!));
  // 12/11, 12-11 (day first)
  s = replaceAll(s, /(?<![\d.,/-])(\d{1,2})[/-](\d{1,2})(?![\d/-]|\.\d)/, (m) => pushExplicit(+m[1]!, +m[2]!, undefined));
  // 12 nov, 12th nov, 12-nov-2026, 12 november 2026
  const plausibleYear = (y: string | undefined) => (y && Math.abs(Number(y) - ref.y) <= 2 ? Number(y) : undefined);
  s = replaceAll(s, /(?<![\d.,])(\d{1,2})(?:st|nd|rd|th)?[\s-]*([a-z]{3,9})\.?(?:[\s-]+(\d{4}))?(?![a-z\d])/, (m) => {
    const mo = MONTHS[m[2]!];
    if (!mo) return null;
    const y = plausibleYear(m[3]);
    const rep = pushExplicit(+m[1]!, mo, y);
    if (rep && m[3] && y === undefined) return `${rep} ${m[3]} `; // year-looking number that is not a year stays an amount
    return rep;
  });
  // nov 12, nov 12th
  s = replaceAll(s, /(?<![a-z])([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?![\d,.]|\s*(?:k|l|lakhs?|lacs?|cr)(?![a-z]))(?![a-z])/, (m) => {
    const mo = MONTHS[m[1]!];
    if (!mo) return null;
    return pushExplicit(+m[2]!, mo, undefined);
  });
  const relRe = (words: string[]) => new RegExp(`(?<![a-z])(?:${words.map(esc).join('|')})(?![a-z])`);
  s = replaceAll(s, relRe(YESTERDAY_WORDS), () => {
    dates.push({ kind: 'relative', offsetDays: -1 });
    return ' #date# ';
  });
  s = replaceAll(s, relRe(TODAY_WORDS), () => {
    dates.push({ kind: 'relative', offsetDays: 0 });
    return ' #date# ';
  });

  // ---- 4. times (10:30, 10:30 am, 10am)
  s = replaceAll(s, /(?<![\d.,])\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:am|pm|a\.m\.|p\.m\.))?(?![\d])/, () => ' #time# ');
  s = replaceAll(s, /(?<![\d.,])\d{1,2}(?:\.\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)(?![a-z])/, () => ' #time# ');

  // ---- 5. amounts
  const amounts: AmountHit[] = [];
  const amountRe =
    /(?<![a-z\d.,])(₹|rs\.?|inr|rupees?)?\s*(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?:\s*(k|lakhs?|lacs?|l|crores?|cr)(?![a-z]))?(?:\s*(\/-|rs\.?|rupees?|inr)(?![a-z]))?(?![a-z\d])/;
  s = replaceAll(s, amountRe, (m) => {
    const [, pre, num, suffixRaw, post] = m;
    let suffix: string | undefined = suffixRaw;
    const base = parseInrToPaise(num!);
    if (base == null) return null;
    let tail = '';
    if (suffix === 'cr' && base > 10 * 100) {
      // "25000 cr" is "credited", not crore
      suffix = undefined;
      tail = ' cr ';
    }
    const paise = suffix ? base * MULT[suffix]! : base;
    amounts.push({ paise, marked: !!pre || !!post });
    return ` #amt# ${tail}`;
  });

  // ---- amount decision
  let amountPaise: number | null = null;
  if (amounts.length) {
    const marked = amounts.filter((a) => a.marked);
    const pool = marked.length ? marked : amounts;
    const distinct = [...new Set(pool.map((a) => a.paise))];
    if (distinct.length > 1) flags.push('MULTI_AMOUNT');
    amountPaise = Math.max(...distinct);
    if (amountPaise <= 0 || amountPaise > MAX_PAISE) flags.push('AMOUNT_RANGE');
  }
  const isEntry = amountPaise !== null;

  const text = s.replace(/\s+/g, ' ');

  // ---- direction
  const wordHit = (w: string) => new RegExp(`(?<![a-z0-9])${esc(w).replace(/ /g, '\\s+')}(?![a-z0-9])`).test(text);
  let inScore = 0;
  let outScore = 0;
  for (const w of inflowWords) if (wordHit(w)) inScore += WEAK_DIRECTION.has(w) ? 1 : 2;
  for (const w of outflowWords) if (wordHit(w)) outScore += WEAK_DIRECTION.has(w) ? 1 : 2;
  let direction: 'inflow' | 'outflow' = 'outflow';
  if (inScore > outScore) direction = 'inflow';
  else if (outScore > inScore) direction = 'outflow';
  else if (isEntry) flags.push('DIRECTION_GUESSED');
  // A request ("send me 10,000", "pls pay 500", "can you transfer?") is not a payment that happened: Review decides.
  if (isEntry && /(?<![a-z])(send|pay|transfer|give|gpay|anupu|anuppu)\s+(me|us|him|her|them)(?![a-z])|(?<![a-z])(pls|plz|please|kindly|need|want|can you|could you)(?![a-z])|\?\s*$/.test(text)) {
    flags.push('LOOKS_LIKE_REQUEST');
  } else if (isEntry && NOT_HAPPENED.test(text)) {
    flags.push('LOOKS_LIKE_REQUEST');
  } else if (
    // Not paid yet ("will pay tomorrow", "pay 500 to Ravi"): nothing has happened to book.
    isEntry &&
    !/(?<![a-z])(paid|sent|received|recd|rcvd|got|gave|given|spent|transferred|deposited|withdrew|kudut\w+|kodut\w+|anup\w+|katti\w+|pott\w+|va?nth?d?h?u?\w*chu)(?![a-z])/.test(text) &&
    (/(?<![a-z])(will|shall|should|must|going to|need to|have to|has to|to be) (be )?(pay|paid|send|give|transfer|receive|get|come|collect)/.test(text) || /(?<![a-z])(tomorrow|naalaiku|nalaiku|naalai)(?![a-z])/.test(text) || /^\s*pay (#amt#|to )/.test(text))
  ) {
    flags.push('LOOKS_LIKE_REQUEST');
  }

  // ---- mode & bank
  let mode: TextMode = 'unknown';
  for (const [m, re] of MODE_PATTERNS)
    if (re.test(text)) {
      mode = m;
      break;
    }
  const bankName = findBankInText(text);
  const bankHint = bankName || last4 ? { bankName, last4 } : null;
  if (mode === 'unknown' && bankHint) mode = 'bank';

  // ---- date
  let txnAt = messageTs;
  if (dates.length) {
    const first = dates[0]!;
    const sameAsFirst = (d: DateHit) =>
      d.kind === first.kind && d.offsetDays === first.offsetDays && d.d === first.d && d.m === first.m && d.y === first.y;
    if (!dates.every(sameAsFirst)) flags.push('DATE_GUESSED');
    if (first.kind === 'relative') {
      if (first.offsetDays) {
        const dayNum = localDayNumber(messageTs, tz) + first.offsetDays;
        const u = new Date(dayNum * DAY_MS);
        txnAt = wallClockToDate(tz, u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate());
      }
    } else {
      let y = first.y ?? ref.y;
      if (first.y === undefined && validYmd(y, first.m!, first.d!)) {
        const cand = wallClockToDate(tz, y, first.m!, first.d!);
        if (cand.getTime() > messageTs.getTime() + 10 * DAY_MS) y -= 1;
      }
      if (validYmd(y, first.m!, first.d!)) {
        const sameDay = y === ref.y && first.m === ref.m && first.d === ref.d;
        txnAt = sameDay ? messageTs : wallClockToDate(tz, y, first.m!, first.d!);
      } else if (!flags.includes('DATE_GUESSED')) flags.push('DATE_GUESSED');
    }
    if (txnAt.getTime() > messageTs.getTime() + DAY_MS) flags.push('DATE_FUTURE');
  }

  // ---- party
  const dirWords = new Set([...inflowWords, ...outflowWords]);
  // "need to pay 120 to Ram Traders": the "to" before a verb names nobody, so it reads as "paid 120 to Ram Traders".
  const tokens = withoutOwnAccount(text)
    .replace(/(?<![a-z])to (?:be )?(?:pay|paid|give|given|send|sent|transfer|transferred|settle|clear|remit|return|refund)(?![a-z])/g, ' paid ')
    .replace(/(?<![a-z])to (?:be )?(?:receive|received|collect|collected|get)(?![a-z])/g, ' received ')
    .split(/[\s,;:!?()"]+/)
    .map((t) => t.replace(/^[.'\-_*]+|[.'\-_*]+$/g, ''))
    .filter(Boolean);
  const isStop = (t: string) =>
    t.startsWith('#') ||
    /\d/.test(t) ||
    MODE_WORDS.has(t) ||
    BANK_WORDS.has(t) ||
    FILLER.has(t) ||
    dirWords.has(t) ||
    PARTY_TRIGGERS.has(t) ||
    POSTPOSITIONS.has(t) ||
    TODAY_WORDS.includes(t) ||
    YESTERDAY_WORDS.includes(t) ||
    t in MONTHS ||
    /^[^a-z]+$/.test(t);
  const collect = (from: number, skipAmounts: boolean): string | null => {
    const words: string[] = [];
    let j = from;
    if (skipAmounts) while (j < tokens.length && tokens[j] === '#amt#') j++;
    for (; j < tokens.length && words.length < 4; j++) {
      const t = tokens[j]!;
      if (t === 'and' && words.length && /^(sons?|co|company|brothers|bros|associates|daughters)$/.test(tokens[j + 1] ?? '')) { words.push(t, tokens[j + 1]!); break; }
      if (isStop(t)) break;
      words.push(t);
    }
    return words.length ? words.join(' ') : null;
  };
  let party: string | null = null;
  if (isEntry) {
    // "paid 6000 commission to Joseph": the name after "to" is who; the word after "paid" is what for.
    for (let i = 1; i < tokens.length && !party; i++)
      if ((tokens[i] === 'to' || tokens[i] === 'from') && !isPlaceTo(tokens, i)) party = collect(i + 1, true);
    for (let i = 0; i < tokens.length && !party; i++)
      if (PARTY_TRIGGERS.has(tokens[i]!) && !isPlaceTo(tokens, i)) party = collect(i + 1, !WEAK_DIRECTION.has(tokens[i]!));
    for (let i = 1; i < tokens.length && !party; i++) {
      if (!POSTPOSITIONS.has(tokens[i]!)) continue;
      let k = i - 1;
      const words: string[] = [];
      while (k >= 0 && words.length < 3 && !isStop(tokens[k]!)) words.unshift(tokens[k--]!);
      if (words.length) party = words.join(' ');
    }
    if (!party) {
      // "salary 12k suresh": a word before the amount and a name after it
      const k = tokens.indexOf('#amt#');
      if (k > 0 && tokens.slice(0, k).some((t) => !isStop(t))) party = collect(k + 1, true);
    }
  }
  // "Plumber Shanmugam" is Shanmugam (a plumber); "customer" alone names nobody in particular.
  // "paid 999 wifi bill": what was paid for, not who (a name given after "to" / "from" is kept).
  const named = !!party && new RegExp(`(?<![a-z])(to|from)\\s+(#amt#\\s+)?${esc(party)}(?![a-z])`).test(text);
  const partyName = party && (named || !isOnlyCost(party)) ? withoutRoles(titleCase(party)) : null;

  // ---- confidence
  let confidence = 0;
  if (isEntry) {
    confidence = 0.85;
    if (amounts.some((a) => a.marked)) confidence += 0.05;
    if (mode !== 'unknown') confidence += 0.05;
    if (partyName) confidence += 0.05;
    if (flags.includes('DIRECTION_GUESSED')) confidence -= 0.3;
    if (flags.includes('MULTI_AMOUNT')) confidence -= 0.35;
    if (flags.includes('DATE_FUTURE')) confidence -= 0.25;
    if (flags.includes('DATE_GUESSED')) confidence -= 0.15;
    if (flags.includes('AMOUNT_RANGE')) confidence -= 0.4;
    confidence = Math.round(Math.min(1, Math.max(0, confidence)) * 100) / 100;
  }

  return {
    isEntry,
    amountPaise,
    direction,
    mode,
    bankHint,
    partyName,
    txnAt,
    confidence,
    flags,
  };
}

/** Auto-approve only a clean single-amount entry with a certain direction and no flags at all. */
export function textAutoApprove(e: TextEntry): boolean {
  return e.isEntry && e.amountPaise !== null && e.amountPaise > 0 && e.flags.length === 0;
}
