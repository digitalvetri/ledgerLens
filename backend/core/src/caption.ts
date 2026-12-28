/**
 * Caption first. The text a client types with a WhatsApp attachment (or a plain text message) is read BEFORE the
 * attachment: it says whose books it is (company), what the money was for (purpose → ledger head), who was paid /
 * who paid, and sometimes the amount or a reference. The attachment is the evidence (amount, date, UTR, parties,
 * invoice values). The two are combined by `captionChecks`: the caption decides the purpose, the attachment the
 * figures; where they disagree the entry is held for the client to clarify — nothing is picked or invented.
 *
 * Rules only (no AI), pure, general for any client: no names or test data are built in.
 */
import { assetNamed } from './asset-class';
import { isOnlyCost } from './cost-phrases';
import { EXPENSE_HEAD_WORDS, MORE_HEAD_WORDS } from './expense-heads';
import { FLAGS, type FlagCode } from './validate';
import { owedIntent, owedLater } from './owed-later';
import { accountingOf, movedInHomeBank, purchasePaidFrom, type AccountingIntent } from './caption-accounting';
import { isOwnAccountName, markOwnAccounts, type OwnAccount } from './books';
import { isPlaceTo, plainWords, withoutOwnAccount } from './message-words';
import { ROLE_WORDS, STAFF_WORDS, TRADE_WORK_WORDS, isPlace, rolesOf, withoutRoles } from './party-words';

export interface CaptionIntent {
  /** version of this reading (a stored reading of an older version is read again) */
  v: 2;
  /** the caption as sent (trimmed, one line) */
  text: string;
  /** every amount the caption states, in paise (distinct, in order) */
  amounts: number[];
  /** the one amount stated; null when none or several */
  amountPaise: number | null;
  /** the client's own name / Books company named in the caption (the books it belongs to) */
  company: string | null;
  /** another company of the firm named as the books owner, while this client's name is not in the caption */
  otherCompany: string | null;
  /** who was paid / who paid, as the caption says ("to Ravi", "paid Ravi", "from Kumar") */
  party: string | null;
  /** money out / in, only when the caption says so in so many words (paid / received…) */
  direction: 'in' | 'out' | null;
  /** the standard ledger head a word names (rent → Rent, repair → Repairs & Maintenance), if any */
  head: { name: string; under: string } | null;
  /** what the money was for: the caption without the company, the party, amounts and references (null = nothing) */
  purpose: string | null;
  /** an invoice / bill / UTR reference the caption gives */
  reference: string | null;
  /** the caption says it is a bank statement */
  statement: boolean;
  /** a project / site the caption names ("Anna Nagar site", "Project Skyline"); never inferred */
  project?: string | null;
  /** every person / business the caption names, whatever their role (not only customer / supplier) */
  names?: string[];
  /**
   * The caption came from an earlier text message, and more than one such message could be the one meant: the entry
   * is held for the client to say which (the texts are kept in `text`, none is chosen).
   */
  ambiguous?: boolean;
  /** how the money moved, when the caption says so (cash, UPI, bank transfer, cheque, card) */
  mode?: 'cash' | 'upi' | 'bank' | 'cheque' | 'card' | null;
  /** the caption calls it an advance: money on the person's account, not an expense */
  advance?: boolean;
  /** the party's trade / role as the caption gives it ("plumber"), kept apart from the name */
  role?: string | null;
  /** the caption speaks of staff money (staff / salary / wages advance) */
  staff?: boolean;
  /** the caption pays off an account ("balance", "final", "settlement"): the party's account, not an expense */
  settlement?: boolean;
  /** which voucher the words mean and the account on its other side (absent on readings made before this existed) */
  acct?: AccountingIntent;
  /** the message as read when it names the client's own accounts (their digits and names taken out) */
  readAs?: string;
  /** the message in plain English, when the AI read it: what Books chooses the account from */
  english?: string;
  /** the client's own bank, named where a person would be ("from Vetri bank"): never the party */
  ownBankName?: string;
  /** the one account of the client's own the message names ("deposited in Shop bank") */
  accountId?: string;
}

/** A company the firm keeps books for: the WhatsApp group's own client (`own`) or another client of the firm. */
export interface CaptionCompany {
  name: string;
  own: boolean;
}

const LEGAL = new Set(['pvt', 'private', 'ltd', 'limited', 'llp', 'inc', 'co', 'company', 'corp', 'corporation', 'opc', 'm', 's', 'ms', 'the', 'and']);
const MONTHS = new Set(['jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april', 'may', 'jun', 'june', 'jul', 'july', 'aug', 'august', 'sep', 'sept', 'september', 'oct', 'october', 'nov', 'november', 'dec', 'december']);
/** Words after which the next words name the person paid / paying. `to` / `from` first, then the verbs. */
const PREPS = ['to', 'from'];
const VERBS = ['paid', 'sent', 'received', 'recd', 'rcvd', 'got', 'gave', 'given', 'collected', 'transferred'];
/** Words that end a party name. */
const STOP = new Set([
  'for', 'towards', 'toward', 'as', 'against', 'on', 'via', 'through', 'thru', 'at', 'with', 'by', 'in', 'of', 'and', 'from', 'to', 'is', 'was', 'rs', 'inr', 'rupees',
  'amount', 'amt', 'excess', 'payment', 'paid', 'pay', 'bill', 'bills', 'invoice', 'inv', 'ref', 'utr', 'today', 'yesterday', 'sir', 'madam', 'mam', 'bro', 'anna', 'akka', 'ji',
  'please', 'pls', 'thanks', 'thank', 'ok', 'done', 'account', 'ac', 'acct', 'bank', 'cash', 'upi', 'gpay', 'phonepe', 'paytm', 'neft', 'imps', 'rtgs', 'cheque', 'chq',
  'online', 'month', 'monthly', 'this', 'last', 'next', 'advance', 'balance', 'full', 'part', 'charges', 'charge', 'fees', 'fee',
]);
/** Not a person: the client's own money / account. */
const NOT_PARTY = new Set(['self', 'own', 'me', 'my', 'us', 'our', 'him', 'her', 'them', 'it', 'you', 'mr', 'mrs', 'ms', 'sri', 'shri', 'smt', 'thiru', 'the', 'a', 'an']);
/** The client speaking of itself. */
const FIRST_PERSON = new Set(['i', 'we', 'me', 'us', 'our', 'my', 'naan', 'naanga', 'nanga']);
/** Words that say the money went out / came in, in so many words. */
const OUT_WORDS = new Set([
  'paid', 'sent', 'spent', 'gave', 'given', 'transferred', 'kuduthen', 'koduthen', 'kuduthachu', 'koduthachu', 'katti', 'kattinen',
  // Tamil (transliterated): we / I gave, sent, paid
  'kuduthom', 'koduthom', 'kuduthathu', 'koduthathu', 'kudutha', 'kodutha', 'kuduthu', 'koduthu', 'kuduthiten', 'koduthiten', 'anupinom', 'anuppinom',
  'anupinen', 'anuppinen', 'anupiten', 'anuppiten', 'anupiachu', 'anuppiyachu', 'kattinom', 'kattiyachu', 'pottom', 'potten', 'pottachu',
]);
const IN_WORDS = new Set(['received', 'recd', 'rcvd', 'recvd', 'credited', 'collected', 'vandhuchu', 'vanthuchu', 'vasool', 'vanthathu', 'vandhathu', 'vandhudhu', 'vanthuduchu', 'kidaichathu', 'kidaichudhu', 'kidaichuchu']);
/** Tamil postpositions written as a word of their own: "Shanmugam ku" = to Shanmugam. */
const TO_AFTER = new Set(['ku', 'kku', 'ukku', 'ikku']);
/** …and "Selvam kitta irundhu" = from Selvam. */
const FROM_AFTER = new Set(['kitta', 'kitte', 'kittae', 'kita', 'kittendhu']);
const FROM_TAIL = new Set(['irundhu', 'irunthu', 'irundu', 'irindhu', 'la']);
/** Words before "to" that say the money went out ("transfer to", "advance to"). */
const OUT_BEFORE_TO = new Set(['transfer', 'transferred', 'advance', 'payment', 'paid', 'sent', 'send', 'neft', 'imps', 'rtgs', 'upi', 'gpay', 'given', 'gave']);
/**
 * Words that say how much of an account is being paid ("balance", "final", "part payment"), not what the money was
 * for: a balance paid to a person settles that person's account (an advance given earlier, a bill owed), so they are
 * not a purpose and never become an expense ledger of their own.
 */
const SETTLEMENT_WORDS = new Set(['balance', 'bal', 'settlement', 'settle', 'settled', 'final', 'full', 'part', 'partial', 'remaining', 'pending', 'due', 'dues', 'installment', 'instalment', 'baaki', 'meedhi', 'meethi']);
/** A bank named in the message is where the money moved, never a person or a purpose. */
const BANK_NAMES = new Set(['sbi', 'hdfc', 'icici', 'kotak', 'canara', 'iob', 'boi', 'pnb', 'idbi', 'kvb', 'tmb', 'indusind', 'idfc', 'ubi', 'baroda']);
/** Words that say nothing about what the money was for (taken out of the purpose). */
const PURPOSE_NOISE = new Set(['client', 'clients', 'expense', 'expenses', 'exp', 'rs', 'inr', 'rupees', 'cash', 'bank', 'transfer', 'transferred', 'upi', 'gpay', 'phonepe', 'paytm', 'neft', 'imps', 'rtgs', 'through', 'thru', 'via', 'by', 'ku', 'kku', 'ukku',
  'kitta', 'kitte', 'kittae', 'kita', 'kittendhu', 'irundhu', 'irunthu', 'irundu', 'ac', 'gave', 'given', 'spent', 'refund', 'refunded', 'tomorrow']);
/** Verbs of the Tamil lists above: they say the money moved, not what for. */
const TAMIL_VERBS = new Set([...OUT_WORDS, ...IN_WORDS].filter((w) => !/^(paid|sent|spent|gave|given|transferred|received|recd|rcvd|recvd|credited|collected)$/.test(w)));
/** A number after one of these is a label (flat 203, room 4), not an amount. */
const NUMBER_LABELS = new Set(['flat', 'room', 'door', 'plot', 'shop', 'unit', 'house', 'floor', 'block', 'no', 'sector', 'ward', 'gate', 'seat', 'table', 'item', 'items', 'qty', 'nos', 'phase', 'stage', 'site', 'survey', 'week', 'day', 'month', 'year', 'fy', 'version', 'v', 'batch', 'lot', 'gst']);
/** A number before one of these is a count / measure, not an amount. */
const NUMBER_UNITS = /^(nos?|pcs?|pieces?|kgs?|kg|g|gm|grams?|ltrs?|litres?|liters?|l?ml|units?|months?|days?|weeks?|years?|yrs?|hrs?|hours?|items?|sq\.?ft|sqft|sft|bags?|boxes?|%|percent|persons?|people|members?|staffs?|workers?|employees|labours?|labourers|boys|ladies|trips?|times?|th|st|nd|rd)$/;

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\u00a0\u2009\u202f\r\n\t]/g, ' ');
const words = (s: string) => norm(s).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
const title = (ws: string[]) => ws.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/** A company name's distinguishing words ("Digital Vetri Pvt Ltd" → digital, vetri); its note in brackets dropped. */
export function companyWords(name: string): string[] {
  return words(name.replace(/\s*\([^()]*\)\s*$/, '')).filter((w) => !LEGAL.has(w));
}

/** Where `seq` occurs in `ws` (contiguous), or -1. */
function findSeq(ws: string[], seq: string[]): number {
  if (!seq.length) return -1;
  outer: for (let i = 0; i + seq.length <= ws.length; i++) {
    for (let j = 0; j < seq.length; j++) if (ws[i + j] !== seq[j]) continue outer;
    return i;
  }
  return -1;
}

const MULT: Record<string, number> = { k: 1_000, l: 1_00_000, lakh: 1_00_000, lakhs: 1_00_000, lac: 1_00_000, lacs: 1_00_000 };

/** Amounts, the first reference, and the caption with those taken out (for the word rules). */
function amountsOf(text: string): { amounts: number[]; reference: string | null; rest: string } {
  let s = ` ${norm(text)} `;
  let reference: string | null = null;
  const take = (re: RegExp, keep?: (m: RegExpExecArray) => void) => {
    s = s.replace(new RegExp(re.source, 'g'), (...a) => {
      const m = a.slice(0, -2) as unknown as RegExpExecArray;
      keep?.(m);
      return ' ';
    });
  };
  // references: invoice / bill no / UTR / order / cheque numbers are never amounts
  take(/(?<![a-z])(?:inv(?:oice)?|ref(?:erence)?|utr|rrn|txn|order|po|chq|cheque|receipt|bill\s*(?:no|number|#))\.?\s*(?:no\.?|number|id|#)?\s*[:#.-]?\s*([a-z]{0,6}[/-]?\d[\w/-]*)/, (m) => { reference ??= m[1]!.toUpperCase(); });
  // "for bill 45" beside another figure: the bill's number, not a second amount
  const billNo = /(?<![a-z])((?:for|against|towards)\s+(?:the\s+|your\s+|our\s+)?bill)\s+(\d{1,6})(?![\d,.]*\d|\s*(?:\/-|rs|rupees|k(?![a-z])|lakh))/;
  const others = [...s.replace(billNo, ' ').matchAll(/\d[\d,]*/g)].map((m) => Number(m[0].replace(/,/g, '')));
  if (others.length && Number(billNo.exec(s)?.[2] ?? Infinity) < Math.max(...others)) s = s.replace(billNo, (_m, a: string, n: string) => { reference ??= n; return `${a} `; });
  // account hints, phone numbers, long digit runs (UTRs, account numbers)
  take(/(?<![a-z\d])(?:x{2,}|\*{2,})\s*-?\s*\d{3,6}(?!\d)/);
  take(/(?<![a-z\d])(?:a\/c\.?|ac|acc|acct|account)(?:\s*(?:no|number)\.?)?\s*[:#-]?\s*\d{3,18}(?!\d)/);
  take(/(?<![\d,.])\+?\d{9,}(?![\d,])/);
  // dates: 12/11/2026, 2026-11-12, 12/11, 12 nov, nov 12, 12th
  take(/(?<![\d.,/])\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}(?![\d/.-])/);
  take(/(?<![\d.,/])20\d{2}-\d{1,2}-\d{1,2}(?![\d-])/);
  take(/(?<![\d.,/-])\d{1,2}[/-]\d{1,2}(?![\d/-]|\.\d)/);
  take(new RegExp(`(?<![\\d,.])\\d{1,2}(?:st|nd|rd|th)?\\s*[-/ ]?\\s*(?:${[...MONTHS].join('|')})(?![a-z])(?:\\s*[-/ ]?\\s*\\d{2,4})?`));
  take(new RegExp(`(?<![a-z])(?:${[...MONTHS].join('|')})(?![a-z])\\s*[-/' ]?\\s*\\d{1,4}(?![\\d,])`));
  const amounts: number[] = [];
  const re = /(?:(?<![a-z])(₹|rs\.?|inr|rupees))?\s*(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?(?:\s*(k|l|lakhs?|lacs?|\/-)(?![a-z]))?/g;
  let m: RegExpExecArray | null;
  let out = '';
  let last = 0;
  while ((m = re.exec(s))) {
    if (!m[0].trim() || !/\d/.test(m[0])) continue;
    const before = s.slice(0, m.index).trim().split(/\s+/).pop() ?? '';
    const after = s.slice(m.index + m[0].length).trim().split(/\s+/)[0] ?? '';
    const marked = !!m[1] || !!m[4];
    out += s.slice(last, m.index) + ' ';
    last = m.index + m[0].length;
    if (!marked && (NUMBER_LABELS.has(before.replace(/[^a-z]/g, '')) || NUMBER_UNITS.test(after.replace(/[.,]$/, '')))) continue;
    // "2 damaged sheets returned", "advance1": a count or a label, not two rupees or one ("paid 5 to Ravi" is money).
    const small = !marked && !m[3] && /^\d$/.test(m[2]!);
    if (small && ((/^\d/.test(m[0]) && /[a-z]$/.test(s.slice(0, m.index))) || (/^[a-z]/.test(after) && !/^(rs|inr|rupees?)\b/.test(after) && !VERBS.includes(before)))) continue;
    let paise = Number(m[2]!.replace(/,/g, '')) * 100 + (m[3] ? Number(m[3].padEnd(2, '0')) : 0);
    const mult = m[4] && m[4] !== '/-' ? (MULT[m[4]] ?? 1) : 1;
    paise *= mult;
    if (paise <= 0 || !Number.isFinite(paise)) continue;
    if (!amounts.includes(paise)) amounts.push(paise);
  }
  out += s.slice(last);
  return { amounts, reference, rest: out };
}

const BOUGHT = new Set(['purchase', 'purchased', 'purchases', 'bought']);
const ANY_SHOP = new Set(['store', 'stores', 'shop', 'shops', 'supermarket', 'market', 'mall', 'local', 'nearby', 'departmental', 'department']);

/** The person paid / paying, and which of the caption words it spans (so the purpose and company leave them out). */
/** "Hari and Sons": the word after "and" is part of a firm's name. */
const FIRM_TAIL = /^(sons?|co|company|brothers|bros|associates|daughters)$/;
function partyOf(ws: string[]): { party: string | null; span: [number, number] | null } {
  const pick = (triggers: string[]) => {
    for (let i = 0; i < ws.length; i++) {
      if (!triggers.includes(ws[i]!) || isPlaceTo(ws, i)) continue;
      let j = i + 1;
      while (j < ws.length && (PREPS.includes(ws[j]!) || VERBS.includes(ws[j]!) || NOT_PARTY.has(ws[j]!) && !['self', 'own'].includes(ws[j]!))) j++;
      const got: string[] = [];
      let k = j;
      for (; k < ws.length && got.length < 4; k++) {
        const w = ws[k]!;
        if (w === 'and' && got.length && FIRM_TAIL.test(ws[k + 1] ?? '')) { got.push(w, ws[k + 1]!); k += 2; break; }
        if (STOP.has(w) || BANK_NAMES.has(w) || EXPENSE_HEAD_WORDS[w] || MONTHS.has(w) || /\d/.test(w) || PREPS.includes(w) || VERBS.includes(w)) break;
        got.push(w);
      }
      const named = got.filter((w) => !NOT_PARTY.has(w));
      // "bought from shop": a kind of shop, not the name of one.
      if (ws[i] === 'from' && ws.some((w) => BOUGHT.has(w)) && named.every((w) => ANY_SHOP.has(w))) continue;
      if (named.length && !['self', 'own'].includes(got[0]!)) return { party: title(named), span: [i, k] as [number, number] };
    }
    return null;
  };
  // "Shanmugam ku advance": the words before the postposition name the person paid.
  const before = () => {
    const i = ws.findIndex((w) => TO_AFTER.has(w) || FROM_AFTER.has(w));
    if (i <= 0) return null;
    const got: string[] = [];
    let k = i - 1;
    for (; k >= 0 && got.length < 4; k--) {
      const w = ws[k]!;
      if (STOP.has(w) || NOT_PARTY.has(w) || FIRST_PERSON.has(w) || EXPENSE_HEAD_WORDS[w] || MONTHS.has(w) || /\d/.test(w) || VERBS.includes(w) || OUT_WORDS.has(w)) break;
      got.unshift(w);
    }
    return got.length ? { party: title(got), span: [k + 1, FROM_TAIL.has(ws[i + 1] ?? '') ? i + 2 : i + 1] as [number, number] } : null;
  };
  return pick(PREPS) ?? before() ?? pick(VERBS) ?? { party: null, span: null };
}

/**
 * Reads a caption (or a typed message). `companies`: the firm's clients (the group's own one marked `own`) and the
 * names of their Books companies — a caption that names one of them says whose books it is.
 */
export function interpretCaption(caption: string | null | undefined, companies: readonly CaptionCompany[] = [], accounts: readonly OwnAccount[] = [], opts: { homeBank?: boolean; typed?: boolean } = {}): CaptionIntent | null {
  const text = (caption ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  // A move between accounts the message names ("canara 1234 to canara 5678"); any other message is read as it stands.
  const named = accounts.length ? markOwnAccounts(plainWords(text), accounts) : null;
  const move = named ? interpretCaption(named.text, companies) : null;
  if (named && move && move.amounts.length === 1 && (move.acct?.contra || move.acct?.ownMove)) {
    const c = move.acct.contra;
    const acct = c ? { ...move.acct, contra: { ...c, fromId: c.fromRef ? named.ids[c.fromRef] : null, toId: c.toRef ? named.ids[c.toRef] : null } } : move.acct;
    return { ...move, text: text.slice(0, 500), readAs: named.text, acct };
  }
  const namedIds = named ? [...new Set(Object.values(named.ids))] : [];
  // Read with the spelling put right; the message itself is kept as sent.
  const plain = plainWords(text);
  const { amounts, reference, rest } = amountsOf(plain);
  // "-8,000/-(A/c)" says it went through the account: one word, or its "c" is taken for an initial of the name.
  const ws = words(withoutOwnAccount(rest).replace(/(?<![a-z0-9])a\s*\/\s*c(?![a-z0-9])/g, ' ac ').replace(/(?<![a-z])new\s+(?=(?:client|customer|supplier|vendor|party)(?![a-z]))/g, ' '));
  const named0 = partyOf(ws);
  // "paid 999 wifi bill": what was paid for, not who (a name given after "to" / "from" is kept).
  const found = named0.span && VERBS.includes(ws[named0.span[0]] ?? '') && isOnlyCost(named0.party) ? { party: null, span: null } : named0;
  const { party: readParty, span } = isPlace(withoutRoles(found.party)) && !ws.some((w) => VERBS.includes(w) || OUT_WORDS.has(w) || IN_WORDS.has(w)) ? { party: null, span: null } : found;
  const ownBankName = readParty && isOwnAccountName(readParty, plain, accounts) ? readParty : null;
  const party = ownBankName ? null : readParty;
  // The company that owns the books: named outside the party ("Digital Vetri paid Ravi"). A company named as the
  // party ("received from Kumar Traders") is the other side of the deal, not the books.
  const masked = ws.map((w, i) => (span && i >= span[0] && i < span[1] ? '' : w));
  let company: string | null = null, other: string | null = null;
  let companySpan: [number, number] | null = null;
  const ranked = [...companies].map((c) => ({ c, cw: companyWords(c.name) })).filter((x) => x.cw.length && x.cw.join('').length >= 4).sort((a, b) => b.cw.length - a.cw.length);
  for (const { c, cw } of ranked) {
    const at = findSeq(masked, cw);
    if (at < 0) continue;
    if (c.own && !company) { company = c.name; companySpan = [at, at + cw.length]; }
    else if (!c.own && !other) other = c.name;
  }
  // The client's own name, shortened as people write it: two or more of its words in a row ("Sowndarya Vadavalli"
  // for "Sowndarya Vadavalli CVS"), or the short capital form it carries ("CVS"). Only the client's own name is
  // read this way: a part of another company's name never moves the entry to other books.
  if (!company) {
    const own = companies.find((c) => c.own);
    if (own) {
      const cw = companyWords(own.name);
      const acronyms = new Set((own.name.match(/\b[A-Z]{2,5}\b/g) ?? []).map((a) => a.toLowerCase()).filter((a) => !LEGAL.has(a)));
      // The name without its version / branch number ("Digitalvetri" for "Digitalvetri 2.0"), or its words run
      // together ("Digitalvetri" for "Digital Vetri").
      const core = cw.filter((w) => !/^\d+$/.test(w));
      if (core.length && core.length < cw.length && core.join('').length >= 4) {
        const at = findSeq(masked, core);
        if (at >= 0) { company = own.name; companySpan = [at, at + core.length]; }
      }
      if (!company && core.length >= 2) {
        const at = masked.indexOf(core.join(''));
        if (at >= 0) { company = own.name; companySpan = [at, at + 1]; }
      }
      if (!company) outer: for (let len = cw.length - 1; len >= 2; len--) {
        for (let s0 = 0; s0 + len <= cw.length; s0++) {
          const at = findSeq(masked, cw.slice(s0, s0 + len));
          if (at >= 0) { company = own.name; companySpan = [at, at + len]; break outer; }
        }
      }
      if (!company) {
        const at = masked.findIndex((w) => acronyms.has(w));
        if (at >= 0) { company = own.name; companySpan = [at, at + 1]; }
      }
    }
  }
  // The other company counts only when it is not part of the client's own name ("Vetri" inside "Digital Vetri").
  if (other && company && companyWords(company).join(' ').includes(companyWords(other).join(' '))) other = null;
  const settlement = words(plain).some((w) => SETTLEMENT_WORDS.has(w));
  const purposeWords = masked.filter((w, i) => w && !PURPOSE_NOISE.has(w) && !BANK_NAMES.has(w) && !TAMIL_VERBS.has(w) && !SETTLEMENT_WORDS.has(w) && !(companySpan && i >= companySpan[0] && i < companySpan[1]) && !(other && companyWords(other).includes(w)));
  const purpose = purposeWords.join(' ').trim() || null;
  const headWord = purposeWords.find((w) => EXPENSE_HEAD_WORDS[w]);
  const all = words(plain);
  // "Kumar Yarns paid for VT/101": someone other than the client is the one paying — the word says nothing about the
  // client's money going out (it may well have come in), so it is not read as "out"; the attachment decides.
  const namedPayer = (i: number) => {
    const w = ws[i - 1];
    if (!w || (companySpan && companySpan[1] === i) || ws[i + 1] === 'to') return false;
    return !STOP.has(w) && !NOT_PARTY.has(w) && !FIRST_PERSON.has(w) && !EXPENSE_HEAD_WORDS[w] && !MONTHS.has(w) && !/\d/.test(w);
  };
  const outW = ws.some((w, i) => OUT_WORDS.has(w) && !namedPayer(i)) || ws.some((w, i) => (w === 'to' && OUT_BEFORE_TO.has(ws[i - 1] ?? '')) || TO_AFTER.has(w));
  const inW = all.some((w) => IN_WORDS.has(w)) || ws.some((w, i) => w === 'from' && (ws[i - 1] === 'transfer' || ws[i - 1] === 'transferred'));
  const has = (re: RegExp) => all.some((w) => re.test(w));
  const modeWord: CaptionIntent['mode'] = has(/^(cash|kaasu|rokkam)$/) ? 'cash' : has(/^(cheque|chq|check)$/) ? 'cheque' : has(/^(card|debit|credit)$/) && all.includes('card') ? 'card'
    : has(/^(upi|gpay|phonepe|paytm|bhim|googlepay)$/) ? 'upi' : has(/^(neft|imps|rtgs|bank|transfer|transferred|netbanking)$/) ? 'bank' : null;
  const cleanParty = withoutRoles(party);
  // The one paying, named before the verb, unless that is the client's own name ("Sowndarya Vadavalli paid Ravi").
  const payerRaw = withoutRoles(payerName(ws));
  const payer = payerRaw && !(company && words(payerRaw).some((w) => companyWords(company!).includes(w))) ? payerRaw : null;
  const advance = all.includes('advance') || all.includes('adv') || all.includes('advances');
  const role = rolesOf(party) ?? (all.find((w) => ROLE_WORDS.has(w) && !['client', 'office', 'boy', 'party'].includes(w)) ?? null);
  const partyName = cleanParty && company && findSeq(companyWords(company), words(cleanParty)) >= 0 ? null : cleanParty;
  const said = outW === inW ? null : outW ? ('out' as const) : ('in' as const);
  const head = headWord && !advance ? EXPENSE_HEAD_WORDS[headWord]! : null;
  const mode: CaptionIntent['mode'] = modeWord ?? (purchasePaidFrom(rest, partyName, accounts.map((a) => a.bankName)) || (opts.homeBank && movedInHomeBank(rest, partyName)) ? 'bank' : null);
  const meant = accountingOf({ text: rest, party: partyName, direction: said, purpose, head, advance, mode, companyWords: companySpan ? ws.slice(...companySpan) : [] });
  // "ceiling wiring work to electrician Ravi": work done by a tradesperson is labour, not a ledger named after the job.
  const trade = !!role && role.split(' ').some((w) => TRADE_WORK_WORDS.has(w));
  const work = trade && !!partyName && !advance && !head && said !== 'in' && meant.kind === 'payment' && !meant.ledger && !meant.payFor && !meant.hold && words(purpose ?? '').some((w) => !TRADE_WORK_WORDS.has(w));
  // "Faizal electrician 12500": the trade alone says it is labour, unless it buys materials or settles an account.
  const jobOf = words(purpose ?? '');
  const tradeOnly = !partyName && !/ for (the |our )?(workers?|labou?rs?|labourers) /.test(` ${ws.join(' ')} `) && !advance && !head && said !== 'in' && meant.kind === 'payment' && !meant.ledger && !meant.payFor && !meant.hold && jobOf.some((w) => TRADE_WORK_WORDS.has(w))
    && !jobOf.some((w) => /^(balance|bal|materials?|items?|goods|tools?|purchased?|bought|bill|loan|insurance|refund|return(ed)?)$/.test(w));
  const acct: AccountingIntent = work || tradeOnly ? { ...meant, ledger: { name: 'Labour Charges', under: 'Indirect Expenses', match: '^labou?r( |$)' } } : meant;
  // "Need to pay 120 to Ram Traders", typed: still owed. (The client's own name is not a person it owes.)
  const later = opts.typed ? owedLater(text) : null;
  const owed = later && !(later.party && company && words(later.party).some((w) => companyWords(company!).includes(w))) ? later : null;
  // A move between the client's own accounts has no other person; a customer paying into one is the person named first.
  const payee = acct.contra || acct.ownMove ? null : acct.fromPayer ? payer : partyName;
  const direction = acct.fromPayer ? ('in' as const) : said;
  return {
    v: 2,
    text: text.slice(0, 500),
    amounts,
    amountPaise: amounts.length === 1 ? amounts[0]! : null,
    company,
    otherCompany: company ? null : other,
    party: owed ? owed.party : payee,
    direction: owed ? null : direction,
    head,
    purpose: acct.fromPayer ? null : purpose,
    reference,
    statement: /\b(statement|stmt|passbook)\b/i.test(text),
    project: projectOf(ws),
    names: [...new Set([cleanParty, company, other, payer].filter((n): n is string => !!n))],
    mode,
    advance,
    settlement,
    role,
    staff: all.some((w) => STAFF_WORDS.has(w)),
    acct: owed ? owedIntent(owed) : acct,
    ...(ownBankName ? { ownBankName } : {}),
    ...(namedIds.length === 1 ? { accountId: namedIds[0]! } : {}),
  };
}

const HONORIFIC = new Set(['anna', 'akka', 'sir', 'madam', 'mam', 'bro', 'ji']);
const PROJECT_WORDS = new Set(['project', 'projects', 'site']);
const projectBreak = (w: string) =>
  (STOP.has(w) && !HONORIFIC.has(w)) || PROJECT_WORDS.has(w) || !!EXPENSE_HEAD_WORDS[w] || MONTHS.has(w) || /\d/.test(w) || PREPS.includes(w) || VERBS.includes(w) || NOT_PARTY.has(w);

/** "Project Skyline", "Skyline project", "Anna Nagar site": the name next to the word, up to three words. */
function projectOf(ws: string[]): string | null {
  for (let i = 0; i < ws.length; i++) {
    if (!PROJECT_WORDS.has(ws[i]!)) continue;
    const after: string[] = [];
    for (let k = i + 1; k < ws.length && after.length < 3 && !projectBreak(ws[k]!); k++) after.push(ws[k]!);
    if (ws[i] !== 'site' && after.length) return title(after);
    const before: string[] = [];
    for (let k = i - 1; k >= 0 && before.length < 3 && !projectBreak(ws[k]!); k--) before.unshift(ws[k]!);
    if (before.length) return title(before);
    if (after.length) return title(after);
  }
  return null;
}

/** The one paying when it is named before the verb ("Kumar Yarns paid"): a name, never the client speaking. */
function payerName(ws: string[]): string | null {
  const i = ws.findIndex((w) => OUT_WORDS.has(w));
  if (i <= 0 || ws[i + 1] === 'to') return null;
  const got: string[] = [];
  for (let k = i - 1; k >= 0 && got.length < 4; k--) {
    const w = ws[k]!;
    if (STOP.has(w) || NOT_PARTY.has(w) || FIRST_PERSON.has(w) || EXPENSE_HEAD_WORDS[w] || MONTHS.has(w) || /\d/.test(w) || PROJECT_WORDS.has(w)) break;
    got.unshift(w);
  }
  return got.length ? title(got) : null;
}

const GREETINGS = new Set(['hi', 'hii', 'hello', 'hey', 'good', 'morning', 'evening', 'afternoon', 'night', 'gm', 'gn', 'noted', 'received', 'okay', 'k', 'yes', 'no', 'yeah', 'vanakkam']);

/**
 * A text message that introduces the files sent after it ("these are the Anna Nagar site bills", "rent bills"):
 * it says something about the money (a head, a person, a company, a project, a purpose) and is not itself a
 * payment (no amount). "ok", "thanks", "hi" say nothing.
 */
export function isInstruction(intent: CaptionIntent | null): boolean {
  if (!intent || intent.amounts.length || intent.statement) return false;
  if (intent.head || intent.party || intent.company || intent.otherCompany || intent.project) return true;
  return words(intent.purpose ?? '').some((w) => !GREETINGS.has(w) && !STOP.has(w) && !NOT_PARTY.has(w) && w.length > 2);
}

/** A stored reading, if it is one this code wrote (else null: read the caption again). */
export function storedIntent(v: unknown): CaptionIntent | null {
  return v && typeof v === 'object' && (v as { v?: unknown }).v === 2 && typeof (v as { text?: unknown }).text === 'string' ? (v as CaptionIntent) : null;
}

/** Whether a caption's party and a name on the attachment can be the same person (any distinguishing word shared). */
export function sameParty(captionParty: string, evidence: string | null | undefined): boolean {
  if (!evidence) return false;
  const a = words(captionParty).filter((w) => !NOT_PARTY.has(w) && w.length > 1);
  const b = new Set(words(evidence.replace(/@.*$/, (m) => ` ${m.slice(1)}`)).filter((w) => w.length > 1));
  const squashed = [...b].join('');
  return a.some((w) => b.has(w) || (w.length >= 4 && squashed.includes(w)));
}

/**
 * The caption's name is the printed name with more words around it ("Nandhini Prabhu Vadavalli TV", printed "Nandhini
 * Prabhu"): those are a place or the work. Only for a full name (two words or more): "Murugan" may well be paid for
 * "Murugan Hardware".
 */
export function saysMoreThanName(captionParty: string, printed: string | null | undefined): boolean {
  const name = words(printed ?? ''), said = words(captionParty);
  return name.filter((w) => w.length > 1).length >= 2 && said.length > name.length && findSeq(said, name) >= 0;
}

/** What the attachment shows, for the comparison with the caption. */
export interface CaptionEvidence {
  amountPaise: number | null;
  direction: 'inflow' | 'outflow' | null;
  /** names / UPI ids of the other side as printed (payee for money out, payer for money in); empty = none shown */
  parties: (string | null | undefined)[];
  /** a bill / invoice: its kind */
  billKind?: 'expense' | 'sale' | 'purchase' | 'sale_return' | 'purchase_return' | null;
  /** the attachment's own note (UPI remark, bill description): a standard head it names */
  note?: string | null;
  /** the client's names (a caption naming the client as the party is not a different person) */
  clientNames?: (string | null | undefined)[];
}

export interface CaptionOutcome {
  /** why the entry is held for the client to clarify ([] = caption and attachment agree) */
  flags: FlagCode[];
  /** what the money was for, as the Books head rule reads it (null = the caption says nothing about it) */
  purpose: string | null;
  head: { name: string; under: string } | null;
  caption: string;
  /** the project / site the caption names, kept with the entry and its voucher */
  project?: string | null;
  /** everyone the caption names */
  names?: string[];
  /** the voucher the caption's words mean */
  acct?: AccountingIntent;
}

const RUPEE = 100;

/** Bought for the home, the office or as a gift, or on credit: not plainly goods for the business that are paid for. */
const NOT_STOCK = /\b(home|house|household|family|wife|husband|son|daughter|kids?|children|birthday|gift|gifts|personal|own use|office|staff|credit|udhar|kadan|due|pending|order|ordered)\b/i;
/** Things a business keeps and uses that the asset classes do not list by these names. */
const KEPT = /\b(equipments?|tools?|drill|inverters?|batter(y|ies)|scooty|lorry|tempo|auto|cycles?|tv|television|freezers?|ac|a\/c|fans?|coolers?|land|building|plot)\b/i;
const boughtToSell = (text: string) => !NOT_STOCK.test(text) && !KEPT.test(text) && !assetNamed(text);

/**
 * Caption + attachment → the accounting reading. The caption decides the purpose; the attachment the figures. Held
 * (flags) when the caption's amount, person, purpose or company disagree with the attachment.
 */
export function captionChecks(said: CaptionIntent, ev: CaptionEvidence): CaptionOutcome {
  // "Asset purchase: drill from City Tools" on a payment's screenshot: the photo proves it was paid, so it is the
  // payment to that supplier (what was bought is booked from the bill), not a purchase with nothing to go by.
  const paidSupplier = !ev.billKind && ev.direction === 'outflow' && !!said.party && said.acct?.kind === 'purchase';
  // "Toy purchase" on a paid screenshot: bought and paid for, so it is Purchases. Something a business keeps (a chair,
  // a laptop) or bought for the home / office is still asked: it is an asset, an expense or drawings.
  const paidItem = !ev.billKind && ev.direction === 'outflow' && !paidSupplier && said.acct?.kind === 'purchase' && !!said.acct.hold && boughtToSell(said.text);
  const intent: CaptionIntent = paidSupplier ? { ...said, acct: { kind: 'payment', sure: true, payFor: 'supplier', needsParty: true } }
    : paidItem ? { ...said, acct: { kind: 'payment', sure: true, ledger: { name: 'Purchases', under: 'Purchase Accounts' } } }
    // …and the photo proves which way the money went when the words name only the expense.
    : !ev.billKind && ev.direction === 'outflow' && said.acct?.kind === 'payment' && said.acct.ledger && !said.acct.sure && !said.acct.hold ? { ...said, acct: { ...said.acct, sure: true } } : said;
  const flags: FlagCode[] = [];
  if (intent.ambiguous) flags.push(FLAGS.CAPTION_AMBIGUOUS);
  if (intent.amounts.length && ev.amountPaise != null) {
    const total = intent.amounts.reduce((n, a) => n + a, 0);
    const ok = intent.amounts.some((a) => Math.abs(a - ev.amountPaise!) < RUPEE) || Math.abs(total - ev.amountPaise) < RUPEE;
    if (!ok) flags.push(FLAGS.CAPTION_AMOUNT_MISMATCH);
  }
  const shown = ev.parties.filter((p): p is string => !!p && !!p.trim());
  if (intent.party && shown.length && !shown.some((p) => sameParty(intent.party!, p)) && !(ev.clientNames ?? []).some((c) => c && sameParty(intent.party!, c)))
    flags.push(FLAGS.CAPTION_PARTY_MISMATCH);
  if (intent.otherCompany) flags.push(FLAGS.CAPTION_COMPANY_MISMATCH);
  // Purpose: the caption says money went out but the attachment shows it came in (or the other way); a caption that
  // names a sale on a purchase / expense bill (or an expense on a sales invoice); or the attachment's own note names
  // a different standard head.
  const evDir = ev.direction === 'inflow' ? 'in' : ev.direction === 'outflow' ? 'out' : null;
  const head = intent.head;
  const trade = (h: { name: string } | null) => h?.name === 'Sales' || h?.name === 'Purchases';
  let purposeClash = !!(intent.direction && evDir && intent.direction !== evDir);
  if (head && ev.billKind) {
    const saleSide = ev.billKind === 'sale' || ev.billKind === 'sale_return';
    if (saleSide ? head.name !== 'Sales' : head.name === 'Sales') purposeClash = true;
  }
  if (head && !trade(head) && ev.note) {
    const noteHead = words(ev.note).map((w) => EXPENSE_HEAD_WORDS[w]).find((h) => h && !trade(h));
    if (noteHead && noteHead.name !== head.name) purposeClash = true;
  }
  // The words alone cannot be booked (a loan instalment with no interest given…): a bill explains itself.
  if (!ev.billKind) for (const f of intent.acct?.hold ?? []) if (!flags.includes(f)) flags.push(f);
  if (purposeClash) flags.push(FLAGS.CAPTION_PURPOSE_MISMATCH);
  // The purpose without the attachment's own party name: a caption that only names the person says nothing about
  // what the money was for (the ledger is never picked from the recipient's name).
  let purpose = intent.purpose;
  if (purpose) {
    const partyWords = new Set(shown.flatMap((p) => words(p.replace(/@.*$/, ''))));
    // "Tempo insurance premium" paid to Star Insurance Services: the caption names no one, so the word is the expense.
    const left = words(purpose).filter((w) => !partyWords.has(w) || (!intent.party && !!MORE_HEAD_WORDS[w]));
    purpose = left.join(' ') || null;
  }
  return { flags, purpose, head, caption: intent.text, project: intent.project ?? null, names: intent.names ?? [], ...(intent.acct ? { acct: intent.acct } : {}) };
}

/** The caption as context for an AI read of the attachment (it never replaces what is printed). */
export function captionContext(caption: string | null | undefined): string | null {
  const t = (caption ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!t) return null;
  return `The client's WhatsApp message sent with this file says: "${t.replace(/"/g, "'")}". Read it first, as context only: it tells whose books this is and what the money was for. Record every amount, date, name and reference exactly as printed on the document — never take them from the message.`;
}
