/**
 * How people write on WhatsApp → the words the caption and text-message readers know: common misspellings
 * ("recieved", "petorl"), Tamil written in English letters ("vadagai") and Tamil script ("கொடுத்தேன்"). Only words
 * about money are touched; every other word (names above all) is left exactly as written. Pure, rules only.
 */

import { ROLE_WORDS } from './party-words';
import { tanglishToEnglish, unpaidTrade } from './tanglish';

/** Words a misspelling is corrected to (long enough that a near miss cannot be another everyday word). */
const VOCAB = [
  'received', 'receive', 'transferred', 'transfer', 'deposited', 'deposit', 'withdrew', 'withdrawn', 'withdrawal', 'depreciation', 'advance', 'balance',
  'purchase', 'purchased', 'salary', 'petrol', 'diesel', 'electricity', 'travel', 'travelling', 'maintenance', 'expenses', 'expense', 'payment',
  'invoice', 'refund', 'refunded', 'commission', 'previous', 'supplier', 'customer', 'returned', 'settlement', 'material', 'materials',
  'withdraw', 'credited', 'debited', 'credit', 'collected', 'receipt', 'transport', 'insurance', 'interest', 'stationery', 'internet', 'recharge',
  'telephone', 'discount', 'account', 'bought', 'wages', 'repair', 'against', 'pending', 'settled', 'office', 'cheque',
  'return', 'returns', 'sales', 'goods', 'debit', 'journal', 'provision', 'outstanding', 'accrued', 'payable', 'capital', 'drawings', 'personal', 'introduced', 'invested',
  'savings', 'current', 'company', 'allowed', 'written', 'adjusted', 'adjustment', 'repayment', 'salaries', 'purchases', 'parking', 'servicing', 'yesterday', 'tomorrow', 'through',
];
/** Short words about money: only two letters swapped round ("slaes", "sodl") is taken for a slip, as a near miss may be a name. */
const SHORT = ['sold', 'sale', 'sales', 'cash', 'bank', 'paid', 'sent', 'rent', 'loan', 'goods', 'note', 'debit', 'credit', 'debts', 'bought', 'spent', 'from', 'fuel'];
const VOCAB_SET = new Set(VOCAB);
/** Real words that sit one letter away from a word above. */
const REAL_WORDS = new Set(['supplies', 'supplied', 'patrol', 'maternal', 'traveler', 'traveller', 'travels', 'advances', 'advanced', 'receiver', 'purchaser', 'returner', 'deposits', 'invoiced', 'invoices', 'balanced', 'balances', 'payments', 'transfers', 'refunds', 'suppliers', 'customers', 'costumer', 'purchases', 'receives',
  'precious', 'retained', 'refined', 'relieved', 'created', 'corrected', 'connected', 'brought', 'officer', 'offices', 'repaid', 'accounts', 'wagers', 'recipe', 'recite', 'petrel', 'settler', 'settles', 'receipts', 'interests', 'insurances', 'credits', 'creditor', 'debtor', 'commissioner', 'balances', 'withdraws',
  'padi', 'form', 'lona', 'saleh', 'salem', 'salas', 'salim', 'saless', 'retain', 'retains', 'retainer', 'returnee', 'routine', 'ration', 'rotten', 'retina', 'debts', 'debut', 'currents', 'currency', 'supplied', 'goodss', 'allow', 'alloyed', 'saving', 'sailed', 'sailes', 'companys',
  'miscount', 'valance', 'repayments', 'recurrent', 'internal', 'internals', 'external', 'raccount', 'prepayment', 'resale', 'dispense', 'rebalance', 'surcharge', 'thorough', 'personnel', 'capitol', 'drawing', 'saving', 'interns', 'accounted', 'expensed', 'journey', 'stationary', 'provisions', 'bitten', 'smitten', 'receipted', 'accused', 'playable', 'followed', 'hallowed', 'parting', 'packing', 'marking', 'barking', 'serving', 'infested', 'through', 'discounts', 'discounted']);

const EXACT: Record<string, string> = {
  piad: 'paid', payd: 'paid', paide: 'paid', paidd: 'paid', snet: 'sent', sented: 'sent', spnt: 'spent', spended: 'spent', gived: 'gave', givn: 'given', gvn: 'given',
  retn: 'return', buyed: 'bought', boght: 'bought', selled: 'sold', rnt: 'rent', csh: 'cash', cahs: 'cash', bnk: 'bank', banck: 'bank', laon: 'loan', chque: 'cheque', chq: 'cheque',
  withdrawed: 'withdrew', withdrawd: 'withdrew', withdrawned: 'withdrawn', withdrawl: 'withdrawal', widraw: 'withdraw', widrew: 'withdrew', widrawn: 'withdrawn', widrawed: 'withdrew',
  transferd: 'transferred', tranferd: 'transferred', depositd: 'deposited', purchasd: 'purchased', recvd: 'received', rcvd: 'received', recd: 'received',
  travling: 'travelling', payed: 'paid', paied: 'paid', rcd: 'received', slry: 'salary', trvl: 'travel', depn: 'depreciation', frm: 'from', adv: 'advance',
  // Tamil in English letters
  vadagai: 'rent', vadaga: 'rent', vaadaga: 'rent', vaadagai: 'rent', vaadakai: 'rent', vadakai: 'rent', sambalam: 'salary', samblam: 'salary', munpanam: 'advance', kadan: 'loan',
  sapadu: 'food', saapadu: 'food', sappadu: 'food', saappadu: 'food', kooli: 'labour',
};

/** Tamil script, by the start of the word (its endings change): the word, and a postposition it carries. */
const TAMIL: [RegExp, string][] = [
  [/^(கொடுத்|குடுத்|செலுத்தி|கட்டி|அனுப்பி)/, 'paid'],
  [/^(வந்த|வந்து|கிடைத்|பெற்ற)/, 'received'],
  [/^வாடகை/, 'rent'], [/^சம்பள/, 'salary'], [/^(முன்பண|அட்வான்ஸ்)/, 'advance'], [/^பெட்ரோல்/, 'petrol'], [/^டீசல்/, 'diesel'], [/^கடன்/, 'loan'],
  [/^(மின்சார|கரண்ட்)/, 'electricity'], [/^(சாப்பா|உணவு)/, 'food'], [/^(பயண)/, 'travel'], [/^ரூபா/, 'rupees'], [/^வங்கி/, 'bank'], [/^(ரொக்க|காசு)/, 'cash'],
];

/** Letters changed, added, dropped or swapped between two words. */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  return d[a.length]![b.length]!;
}

/** Its consonants, doubled letters once ("purches" and "purchase" are both "prchs"). */
const consonants = (w: string) => w.replace(/(?!^)[aeiou]/g, '').replace(/(.)\1+/g, '$1');
const swapped = (w: string, v: string) => {
  if (w.length !== v.length || w[0] !== v[0] || w === v) return false;
  const i = [...w].findIndex((c, k) => c !== v[k]);
  return w[i] === v[i + 1] && w[i + 1] === v[i] && w.slice(i + 2) === v.slice(i + 2);
};

function fixWord(w: string): string {
  if (Object.hasOwn(EXACT, w)) return EXACT[w]!;
  if (ROLE_WORDS.has(w) || VOCAB_SET.has(w) || REAL_WORDS.has(w)) return w;
  const short = SHORT.includes(w) ? w : SHORT.find((v) => swapped(w, v));
  if (short) return short;
  if (w.length < 5) return w;
  let best: string | null = null, at = 99;
  for (const v of VOCAB) {
    if ((v[0] !== w[0] && (w.length < 7 || v.length < 7)) || w === `${v}s` || w === `${v}ed`) continue;
    const n = distance(w, v);
    // Two slips only in a long word that still begins and ends like it ("recievd"); otherwise it may be another word.
    const near = n <= 1 || (n === 2 && v.length >= 8 && w.slice(0, 2) === v.slice(0, 2) && w.at(-1) === v.at(-1))
      || (n === 2 && v[0] === w[0] && consonants(v).length >= 4 && consonants(v) === consonants(w));
    if (near && n < at) { best = v; at = n; }
  }
  return best ?? w;
}

const NOT_RETURN = new Set(['rent', 'rents', 'rental', 'rate', 'rates', 'route', 'routine', 'ration', 'retain', 'retained', 'rotten', 'retina', 'retail', 'repair', 'repairs']);
const nearReturn = (w: string): string | null => (/^r[a-z]{3,8}$/.test(w) && /t/.test(w) && /n/.test(w) && !NOT_RETURN.has(w) ? (['return', 'returns', 'returned'].find((v) => distance(w, v) <= 1) ?? ['return', 'returns', 'returned'].find((v) => distance(w, v) <= 2) ?? null) : null);
const nearNote = (w: string) => w.length >= 3 && w[0] === 'n' && !['not', 'now', 'new', 'nos', 'non', 'net', 'nov', 'nor', 'one', 'none', 'nate'].includes(w) && distance(w, 'note') <= 1;
const nearSales = (w: string) => w[0] === 's' && !['same', 'safe', 'sole', 'some', 'salt'].includes(w) && (distance(w, 'sale') <= 1 || distance(w, 'sales') <= 1 || consonants(w) === 'sls');
/** Words the one before or after gives away, however badly they are spelt: "sales rtuen", "credit nte", "bad dbts". */
function fixPhrases(s: string): string {
  return s
    .replace(/(?<![a-z])(sales?|purchases?)(returns?|returned)(?![a-z])/g, '$1 $2')
    .replace(/(?<![a-z])(credit|debit)(notes?)(?![a-z])/g, '$1 $2')
    .replace(/(?<![a-z])(sales?|purchased?|purchases|goods|materials?|items?|stock)(\s+)(r[a-z]{3,8})(?![a-z])/g, (m, a: string, sp: string, w: string) => { const v = nearReturn(w); return v ? `${a}${sp}${v}` : m; })
    .replace(/(?<![a-z])(s[a-z]{2,5})(\s+returns?)(?![a-z])/g, (m, w: string, r: string) => (nearSales(w) ? `sales${r}` : m))
    .replace(/(?<![a-z])(credit|cash)(\s+)(s[a-z]{2,5})(?=\s+(?:of\s+)?(?:rs\.?\s*)?\d|\s+to\s)/g, (m, a: string, sp: string, w: string) => (nearSales(w) ? `${a}${sp}sales` : m))
    .replace(/(?<![a-z])(s[a-z]{2,4})(\s+(?:goods|materials?|items?|products?|stock))(?![a-z])/g, (m, w: string, r: string) => (!['some', 'sent', 'soft', 'said'].includes(w) && distance(w, 'sold') <= 1 ? `sold${r}` : m))
    .replace(/(?<![a-z])(credit|debit)(\s+)(n[a-z]{2,4})(?![a-z])/g, (m, a: string, sp: string, w: string) => (nearNote(w) ? `${a}${sp}note` : m))
    .replace(/(?<![a-z])(credit|debit)(\s+)(?:not|nate|net|no)(?=\s+(?:to|for|from|by)\s)/g, '$1$2note')
    .replace(/(?<![a-z])([cd][a-z]{2,6})(\s+notes?)(?![a-z])/g, (m, w: string, n: string) => { const v = ['credit', 'debit'].find((x) => x[0] === w[0] && distance(w, x) <= 1); return v ? `${v}${n}` : m; })
    .replace(/(?<![a-z])(c[a-z]{2,4})(?![a-z])/g, (w: string) => (/(?<![a-z])(withdrew|withdrawn|withdraw|withdrawal|deposited|deposit)(?![a-z])/.test(s) && !['case', 'cast', 'cost', 'car', 'cars', 'crash', 'cut'].includes(w) && distance(w, 'cash') <= 1 ? 'cash' : w))
    // "receive 500 from Kumar": said of money that came, unless it is still to come ("will receive", "to receive").
    .replace(/(?<![a-z])(?<!(?:to|will|shall|should|must|can|would|may|not|yet)\s)receive(?=\s+(?:rs\.?\s*)?\d|\s+from\s)/g, 'received')
    .replace(/(?<![a-z])bad(\s+)(d[a-z]{2,5})(?![a-z])/g, (m, sp: string, w: string) => (['debt', 'debts'].some((v) => distance(w, v) <= 1) ? `bad${sp}debts` : m));
}

/** The message in lower case with those words put right. */
export function plainWords(text: string): string {
  // "savings to current account 2000": the message's only number is the amount, not the account's number.
  const amountLast = (s: string) => ((s.match(/\d[\d,.]*/g) ?? []).length === 1 ? s.replace(/((?<![a-z])(?:current|savings?|sb)\s+(?:bank\s+)?(?:account|a\/c|acct?|ac))\s+(?=\d{1,3}(?:,\d{2,3})*(?!\d)|\d{4,7}(?!\d))/, '$1 rs ') : s);
  return amountLast(unpaidTrade(fixPhrases(tanglishToEnglish(text.normalize('NFKC').toLowerCase())
    .replace(/[஀-௿]+/g, (w) => TAMIL.find(([re]) => re.test(w))?.[1] ?? w)
    .replace(/(?<![a-z])mun panam(?![a-z])/g, 'advance')
    .replace(/(?<![a-z])(?:current|curent|karant|karent|kerant|karantu) bill(?![a-z])/g, 'electricity bill')
    .replace(/[a-z]+/g, fixWord))));
}

/** "from my current account": where the client's own money moved — it names nobody and says nothing of the purpose. */
export function withoutOwnAccount(text: string): string {
  return text.replace(/(?<![a-z])(?:(?:from|to|in|into|through|via|by|using)\s+)?(?:(?:my|our|the)\s+)*ownbank[a-z](?![a-z])/g, ' ').replace(/(?<![a-z])(?:(?:from|to|in|into|through|via|by|using)\s+)?(?:(?:my|our|own|the|company|business|another|other)\s+)*(?:(?:sbi|hdfc|icici|axis|kotak|canara|iob|boi|pnb|bob|idbi|federal|kvb|tmb|cub|indusind|idfc|ubi)\s+(?:bank\s+)?)?(?:current|savings?|sb)\s+(?:bank\s+)?(?:account|a\/c|acct?|ac|bank)(?![a-z])/g, ' ');
}

const TRAVEL = new Set(['travel', 'travelling', 'traveling', 'auto', 'taxi', 'cab', 'bus', 'train', 'ticket', 'tickets', 'uber', 'ola', 'rapido', 'flight', 'trip']);
const FARE = new Set(['expense', 'expenses', 'charge', 'charges', 'fare', 'ticket', 'tickets', 'cost', 'costs', 'trip']);
/** "travel expenses to Kovai": the word after this "to" is a place, not the person paid. */
export function isPlaceTo(ws: readonly string[], i: number): boolean {
  if (ws[i] !== 'to') return false;
  for (let k = i - 1; k >= 0; k--) {
    if (TRAVEL.has(ws[k]!)) return true;
    if (!FARE.has(ws[k]!)) return false;
  }
  return false;
}
