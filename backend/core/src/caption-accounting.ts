/**
 * What a WhatsApp message (or a caption) means in accounting terms: which voucher it is and which account stands on
 * the other side. The caption reader (caption.ts) calls this on the words it has read; the Books sync turns the
 * answer into the voucher. Rules on the whole message, no AI. Whatever the words do not settle is left out or held
 * (`hold` / `needsParty`): a ledger, a party, a tax or an account is never made up.
 */
import { accountTypeOf, findBankInText, normalizeBankName, BANK_ALIASES } from './books';
import { EXPENSE_HEAD_WORDS } from './expense-heads';
import type { FlagCode } from './validate';

export type VoucherKind = 'payment' | 'receipt' | 'contra' | 'journal' | 'sale' | 'purchase' | 'sale_return' | 'purchase_return';

export interface LedgerSide {
  name: string;
  under: string;
  /** the party of the entry is this account ("{party}" stands for its name in `name`) */
  party?: boolean;
  /** a ledger of the books whose name matches, under the same group, is used instead (when there is exactly one) */
  match?: string;
}

export interface AccountingIntent {
  kind: VoucherKind;
  /** the words themselves say which way the money went (or that none moved): no "was it in or out?" question */
  sure: boolean;
  /** the account on the other side of the bank / cash */
  ledger?: LedgerSide;
  /** the money is on the account of a customer / a supplier */
  payFor?: 'customer' | 'supplier';
  /** this cannot be booked until a person / business is named */
  needsParty?: boolean;
  /** bank ↔ cash, or between two of the client's own banks */
  contra?: { from: 'bank' | 'cash'; to: 'bank' | 'cash'; fromBank?: string | null; toBank?: string | null; fromType?: 'current' | 'savings' | null; toType?: 'current' | 'savings' | null; fromId?: string | null; toId?: string | null; fromRef?: string | null; toRef?: string | null };
  /** a move between the client's own accounts (both known or not): it pays nobody */
  ownMove?: boolean;
  /** the person who sent the money is the one named before the verb ("Kumar sent 5000 to our current account") */
  fromPayer?: boolean;
  journal?: { dr: LedgerSide; cr: LedgerSide };
  /** still to be paid by the business / to it (owed-later.ts): on the account of the person named, no money moved */
  owed?: 'payable' | 'receivable';
  hold?: FlagCode[];
}

export interface ReadWords {
  /** the message in plain words (lower case, spelling put right) */
  text: string;
  party: string | null;
  direction: 'in' | 'out' | null;
  purpose: string | null;
  head: { name: string; under: string } | null;
  advance: boolean;
  mode: 'cash' | 'upi' | 'bank' | 'cheque' | 'card' | null;
  /** words of the client's own name */
  companyWords: string[];
}

const DEBTORS = 'Sundry Debtors', CREDITORS = 'Sundry Creditors', EXPENSES = 'Indirect Expenses', LIABILITIES = 'Current Liabilities';
const party = (under: string): LedgerSide => ({ name: '{party}', under, party: true });

/** Words a movement between the client's own bank and cash may hold; any other word means it is something else. */
const CONTRA_WORDS = new Set([
  'from', 'to', 'in', 'into', 'the', 'a', 'of', 'and', 'by', 'via', 'through', 'bank', 'banks', 'cash', 'kaasu', 'atm', 'account', 'ac', 'acc', 'acct', 'money', 'amount', 'amt', 'rs', 'inr', 'rupees', 'lakh', 'lakhs', 'k', 'l',
  'transferred', 'transfer', 'moved', 'sent', 'withdrew', 'withdrawn', 'withdrawal', 'withdraw', 'deposited', 'deposit', 'self', 'own', 'our', 'my', 'we', 'i', 'have', 'has', 'was', 'is', 'hand', 'office', 'petty', 'counter', 'taken', 'took', 'today', 'yesterday',
  'on', 'at', 'la', 'le', 'pottom', 'potten', 'pottachu', 'eduthom', 'eduthen', 'eduthachu', 'client', 'neft', 'imps', 'rtgs', 'upi', 'done', 'sir', 'state', 'india', 'as', 'some',
]);
/** …and those of a move that names the kind of account. */
const OWN_ACCOUNT_WORDS = new Set([...CONTRA_WORDS, 'current', 'savings', 'saving', 'sb', 'another', 'other', 'one', 'company', 'business', 'firm', 'c']);
/** Words that say nothing about what the money was for. */
const EMPTY_WORDS = new Set(['paid', 'pay', 'payment', 'payments', 'sent', 'received', 'receive', 'amount', 'amt', 'for', 'to', 'from', 'the', 'a', 'of', 'in', 'on', 'and', 'previous', 'old', 'earlier', 'last', 'against', 'towards', 'bill', 'bills', 'invoice', 'invoices', 'this', 'done', 'sir', 'month', 'monthly', 'we', 'i', 'is', 'was', 'his', 'her', 'their', 'given', 'gave', 'today', 'yesterday', 'with', 'purchase', 'purchases']);
const TAXES: [RegExp, LedgerSide][] = [
  [/\bgst\b/, { name: 'GST Payable', under: 'Duties & Taxes' }],
  [/\btds\b/, { name: 'TDS Payable', under: 'Duties & Taxes' }],
  [/\b(epf|pf)\b/, { name: 'PF Payable', under: 'Duties & Taxes' }],
  [/\besi\b/, { name: 'ESI Payable', under: 'Duties & Taxes' }],
  [/\badvance (income )?tax\b/, { name: 'Advance Income Tax', under: 'Current Assets' }],
];
/** A shop named only as the place: "in store", "from the local market", "at a departmental store". */
const BOUGHT_AT = /\b(?:in|at|from) (?:the |a |our |my )?(?:local |nearby |departmental |department )?(?:stores?|shops?|supermarket|market|mall)\b/g;
/** Nouns that only say goods were bought / sold. */
const GOODS = new Set(['goods', 'good', 'material', 'materials', 'stock', 'stocks', 'raw', 'items', 'item', 'products', 'product', 'credit', 'udhar', 'kadan']);

const BANK_WORD = `(?:${Object.values(BANK_ALIASES).flat().sort((a, b) => b.length - a.length).join('|')})`;
const KIND = '(?:current|savings?|sb)', NOUN = '(?:account|acct?|acc|a c|bank)';
const TYPED = new RegExp(` ownbank[a-z] | ${KIND} (?:bank )?${NOUN} | ${KIND} (?:to|into) (?:\\w+ ){0,2}${KIND} | (?:from|to) (?:\\w+ ){0,2}${KIND} (?:to|from) `);
const TO_OWN = new RegExp(` (?:to|in|into) (?:(?:my|our|own|the|company|business|other|another) )*(?:(?:${BANK_WORD} (?:bank )?)?${KIND} (?:bank )?${NOUN}|ownbank[a-z]) `);
/** An account of the client's, named in the message (core/books markOwnAccounts). */
const OWN_REF = /^ownbank[a-z]$/;
const UNCLEAR_MOVE: AccountingIntent = { kind: 'payment', sure: false, ownMove: true, hold: ['BANK_UNCLEAR'] };

/**
 * A move that names the client's own accounts by kind ("savings account to current account") or only as its own ("my
 * bank account to another own bank account"): a Contra when both ends are said, held when one is not. Null: the
 * message is not one (a customer paying in, a payment made out of that account…), so it is read as usual.
 */
function ownAccounts(t: string, others: boolean, inMoney: boolean, unknown: (w: string) => boolean): AccountingIntent | null {
  const is = (re: RegExp) => re.test(t);
  if (!TYPED.test(t)) {
    const toOwn = / (?:to|into) (?:my |our |another |other )*(?:own |my |our )(?:own )?(?:bank account|bank|account) /;
    return !others && !inMoney && toOwn.test(t) && !is(/ cash /) && !findBankInText(t) ? UNCLEAR_MOVE : null;
  }
  if (others) {
    // "Kumar sent 5000 to our current account" is money from Kumar; "paid from current account to Ravi" is a payment.
    if (inMoney || !TO_OWN.test(t)) return null;
    const ws = t.trim().split(' ');
    const verb = ws.findIndex((w) => /^(sent|transferred|deposited|paid|gave)$/.test(w));
    return ws.slice(0, Math.max(verb, 0)).some((w) => unknown(w) && !/\d/.test(w)) ? { kind: 'receipt', sure: true, needsParty: true, fromPayer: true } : UNCLEAR_MOVE;
  }
  const s = t.trim();
  const a = /\bfrom (.+?) (?:to|into|in) (.+)$/.exec(s), b = /\b(?:to|into|in) (.+?) from (.+)$/.exec(s), c = /^(.*?) (?:to|into|in) (.+)$/.exec(s), d = /\bfrom (.+)$/.exec(s);
  const [from, to] = a ? [a[1]!, a[2]!] : b ? [b[2]!, b[1]!] : c ? [c[1]!, c[2]!] : d ? [d[1]!, 'cash'] : [null, null];
  if (inMoney && !a && !b && !d) return null;
  if (from === null || to === null || (d && !a && !b && !c && !is(/ (cash|withdrew|withdrawn|withdrawal|withdraw) /))) return UNCLEAR_MOVE;
  const side = (x: string) => ({ bank: findBankInText(x), type: accountTypeOf(x), ref: /\bownbank[a-z]\b/.exec(x)?.[0] ?? null, cash: /\b(cash|hand)\b/.test(x) });
  const f = side(from), g = side(to);
  const isBank = (x: typeof f) => !!(x.bank || x.type || x.ref);
  if (isBank(f) && isBank(g)) return f.ref === g.ref && f.bank === g.bank && f.type === g.type ? UNCLEAR_MOVE : { kind: 'contra', sure: true, contra: { from: 'bank', to: 'bank', fromBank: f.bank, toBank: g.bank, fromType: f.type, toType: g.type, fromRef: f.ref, toRef: g.ref } };
  if (f.cash && isBank(g)) return { kind: 'contra', sure: true, contra: { from: 'cash', to: 'bank', toBank: g.bank, toType: g.type, toRef: g.ref } };
  if (isBank(f) && g.cash) return { kind: 'contra', sure: true, contra: { from: 'bank', to: 'cash', fromBank: f.bank, fromType: f.type, fromRef: f.ref } };
  return UNCLEAR_MOVE;
}

/** General uses of cash drawn for the business; a named cost ("for labour") or person is a payment too, so not here. */
const CASH_USE = /^((the|our|daily|day|general|site|sites|office|shop|company|business|petty|cash|misc|miscellaneous|work|use|usage|purpose|expense|expenses|on) )+$/;
/** "withdrew cash from bank for site expenses": the cash was drawn, not yet spent, so that use says nothing more. */
function withoutCashUse(t: string): string {
  const m = / (withdrew|withdrawn|withdrawal|withdraw) /.test(t) && / (cash|atm) /.test(t) ? /^(.* )for (.+)$/.exec(t) : null;
  return m && CASH_USE.test(m[2]!) ? m[1]! : t;
}

/** Words that say a purchase is not (fully) paid yet, or not made yet: a bank named beside them moved nothing. */
const NOT_PAID = / (credit|udhar|kadan|due|pending|later|unpaid|not|yet|will|shall|order|ordered|to be|to pay|balance|bal|advance|tomorrow|naalaiku|nalaiku) /;

/**
 * "200 purchased from Ananth Traders hdfc": the bank's name alone, said last or after "by / through / from", is how it
 * was paid, the same as "hdfc bank" or "neft". Not when it is part of the supplier's name ("Axis Traders"), when the
 * message says it is still owed, or when the client is known to have no account at that bank.
 */
export function purchasePaidFrom(text: string, supplier: string | null, ownBanks: readonly (string | null | undefined)[]): boolean {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  if (!supplier || findBankInText(supplier.toLowerCase()) || !/ (purchased?|purchases|bought) /.test(t) || NOT_PAID.test(t)) return false;
  const m = new RegExp(` (?:by|through|thru|via|using|from|with) (?:my |our |the )?(${BANK_WORD}) (?:(?:account|acct?|acc|a c|ac|card|(?:x+)?\\d+) )*$| (${BANK_WORD}) (?:(?:account|acct?|acc|a c|ac|(?:x+)?\\d+|today|yesterday) )*$`).exec(t);
  const bank = m && findBankInText(m[1] ?? m[2]!);
  const own = ownBanks.map(normalizeBankName).filter((b): b is string => !!b);
  return !!bank && (!own.length || own.includes(bank));
}

/**
 * "purchase of 1000", "sold goods 5000", with nothing said of the payment, when the business has told its one bank: the
 * money moved in that bank. Not when the words say it is owed, ordered or in cash, nor a sale to a named customer (who
 * may owe it).
 */
export function movedInHomeBank(text: string, party: string | null): boolean {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  if (NOT_PAID.test(t) || / (cash|returns?|returned|note) /.test(t)) return false;
  return / (purchased?|purchases|bought) /.test(t) || (!party && / (sold|sales?) /.test(t));
}

export function accountingOf(r: ReadWords): AccountingIntent {
  const t = withoutCashUse(` ${r.text.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `);
  const is = (re: RegExp) => re.test(t);
  const ws = t.trim().split(' ');
  const inMoney = is(/ (received|recd|rcvd|recvd|credited|collected|got|vasool|va?nth?d?h?u?chu|vanthathu|vandhathu) /) && !is(/ discount received /);
  const outMoney = is(/ (paid|spent|sent|gave|given|transferred|repaid|kuduth\w*|koduth\w*|anupp?i\w*|katti\w*|pott\w+) /);
  const own = new Set(r.companyWords);
  const unknownWords = (known: Set<string>) =>
    ws.filter((w) => !/\d/.test(w) && !known.has(w) && !own.has(w) && !findBankInText(w));

  // ---- the owner's own money
  if (is(/ (drawings?|personal (use|expenses?|purpose)|(owner|proprietor) (withdrew|took|withdrawn)) | personal (?!(loan|guarantee|accident|care|computer|insurance|account|ac|a c|bank|trainer|assistant) )/) && !inMoney && !is(/ not personal /))
    return { kind: 'payment', sure: true, ledger: { name: 'Drawings', under: 'Capital Account', match: 'drawing' } };
  if (is(/ capital (introduced|brought|infused|invested|added|contribution) | (introduced|brought in|invested) capital /))
    return { kind: 'receipt', sure: true, ledger: { name: 'Capital A/c', under: 'Capital Account', match: 'capital' } };

  // ---- the client's own current / savings account, or "my own bank account"
  const ownMove = ownAccounts(t, unknownWords(OWN_ACCOUNT_WORDS).some((w) => !OWN_REF.test(w)), inMoney, (w) => !OWN_REF.test(w) && !OWN_ACCOUNT_WORDS.has(w) && !own.has(w) && !findBankInText(w));
  if (ownMove) return ownMove;

  // ---- bank ↔ cash
  const contra = ((): AccountingIntent['contra'] | 'unclear' | null => {
    const extra = unknownWords(CONTRA_WORDS).length > 0;
    if (is(/ (withdrew|withdrawn|withdrawal|withdraw|eduth\w+) /) && (is(/ (bank|atm|cash|account) /) || !r.party)) return extra ? 'unclear' : { from: 'bank', to: 'cash' };
    if (is(/ cash /) && (is(/ (deposited|deposit) /) || is(/ bank la .*pott\w+ /)) && !unknownWords(CONTRA_WORDS).some((w) => w !== 'paid' && w !== 'put')) return { from: 'cash', to: 'bank' };
    if (is(/ from (the )?(bank|account) to (the )?(cash|hand) | bank to cash /) && !extra) return { from: 'bank', to: 'cash' };
    if (is(/ from (the )?cash to (the )?(bank|account) | cash to bank /) && !extra) return { from: 'cash', to: 'bank' };
    const bb = /\bfrom (.+?) to (.+?)$/.exec(t.trim());
    const a = bb && findBankInText(bb[1]!), b = bb && findBankInText(bb[2]!);
    if (a && b && a !== b && !extra) return { from: 'bank', to: 'bank', fromBank: a, toBank: b };
    return null;
  })();
  if (contra === 'unclear') return { kind: 'payment', sure: false, hold: ['LEDGER_UNCLEAR'] };
  if (contra) return { kind: 'contra', sure: true, contra };

  // ---- no money moved: a journal
  if (is(/ discount (allowed|given) /)) return { kind: 'journal', sure: true, needsParty: true, journal: { dr: { name: 'Discount Allowed', under: EXPENSES }, cr: party(DEBTORS) } };
  if (is(/ discount received /)) return { kind: 'journal', sure: true, needsParty: true, journal: { dr: party(CREDITORS), cr: { name: 'Discount Received', under: 'Indirect Incomes' } } };
  if (!inMoney && !outMoney) {
    if (is(/ depreciation /))
      return { kind: 'journal', sure: true, journal: { dr: { name: 'Depreciation', under: EXPENSES, match: '^depreciation( a/?c| expenses?)?$' }, cr: { name: 'Accumulated Depreciation', under: 'Fixed Assets', match: 'acc(umulated)?\\.?\\s*dep' } } };
    if (is(/ bad debts? | written off | write off /))
      return { kind: 'journal', sure: true, needsParty: true, journal: { dr: { name: 'Bad Debts', under: EXPENSES, match: 'bad debts?' }, cr: party(DEBTORS) } };
    if (is(/ (provision|accrued|outstanding|payable) /)) {
      const words = ws.filter((w) => !/\d/.test(w) && !EMPTY_WORDS.has(w) && !own.has(w) && !/^(provision|accrued|outstanding|payable|rs|rupees|expenses?|made|entry|client)$/.test(w)).slice(0, 3);
      const head = r.head && r.head.under === EXPENSES ? r.head.name : words.length ? words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ') : null;
      return head && !r.party
        ? { kind: 'journal', sure: true, journal: { dr: { name: head, under: EXPENSES }, cr: { name: `${head} Payable`, under: LIABILITIES } } }
        : { kind: 'journal', sure: false, hold: ['LEDGER_UNCLEAR'] };
    }
    if (is(/ (journal|jv|adjusted|adjustment|adjust) /)) return { kind: 'journal', sure: false, hold: ['LEDGER_UNCLEAR'] };
  }

  // ---- returns and notes
  // "Sales return" / "purchase return" says which it is; "from" or "to" after it only names the party.
  const said = is(/ sales? (returns?|returned) /) !== is(/ purchased? (returns?|returned) /);
  const saleBack = said ? is(/ sales? (returns?|returned) /) : is(/ sales? returns? | (returned|return) (by|from) | credit note (to|for) /);
  const purchaseBack = said ? !saleBack : is(/ purchase returns? | (returned|return) to | debit note (to|for|on) | credit note (from|by) /);
  if (!/loan/.test(t) && saleBack !== purchaseBack && (is(/ (sales? returns?|purchase returns?|goods|materials?|items?|stock|notes?) /))) {
    if (inMoney || outMoney) return { kind: inMoney ? 'receipt' : 'payment', sure: true, payFor: saleBack ? 'customer' : 'supplier', needsParty: true };
    return { kind: saleBack ? 'sale_return' : 'purchase_return', sure: true, needsParty: true };
  }
  if (is(/ (credit|debit) note /)) return { kind: 'journal', sure: false, hold: ['NOTE_MEANING_UNCLEAR'] };

  const expenseWord = ws.some((w) => EXPENSE_HEAD_WORDS[w]?.under === EXPENSES) || is(/ (commission|salesman|promotion|tax) /);
  // ---- goods sold / bought (the invoice itself, on credit or in cash)
  if (!expenseWord && is(/ (sold|sales?) /) && !outMoney && !inMoney && r.mode !== 'upi' && r.mode !== 'bank' && r.mode !== 'cheque' && r.mode !== 'card')
    return { kind: 'sale', sure: true, ...(r.mode === 'cash' ? {} : { needsParty: true }) };
  if (!expenseWord && is(/ (sold|sales?) /) && !outMoney && !is(/ (purchased?|bought) .*for (re)?sale /)) return { kind: 'receipt', sure: true, ...(r.party ? { payFor: 'customer' as const } : {}) };
  const bought = is(/ (purchased?|purchases|bought) /);
  if (!expenseWord && bought && !inMoney) {
    // "for the company" says whose purchase it is, not what was bought.
    const what = (r.purpose ?? '').toLowerCase().replace(/\bfor (the |our |my )?(company|business|firm|factory|production|manufacturing)\b/g, ' ');
    // "purchased in store": the shop is where it was bought, not what. A shop that names its goods ("medical shop") stays.
    const place = what.replace(BOUGHT_AT, ' ');
    const atShop = place !== what;
    const byCard = is(/ (by|through|via|using|with) (debit |credit )?card /); // how it was paid, not what was bought
    const nouns = words(place).filter((w) => !EMPTY_WORDS.has(w) && !(byCard && w === 'card') && !/^(purchased?|purchases|bought)$/.test(w));
    const onlyGoods = nouns.every((w) => GOODS.has(w));
    if (onlyGoods && r.party && (outMoney || (r.mode && r.mode !== 'cash'))) return { kind: 'payment', sure: true, payFor: 'supplier', needsParty: true };
    if (onlyGoods && (outMoney || (r.mode && r.mode !== 'cash'))) return { kind: 'payment', sure: true, ledger: { name: 'Purchases', under: 'Purchase Accounts' } };
    // No supplier is named and nothing says it is on credit: there is nobody it could be owed to, so it was paid for.
    if (onlyGoods && (nouns.length > 0 || atShop) && !r.party && r.mode !== 'cash' && !is(/ (credit|udhar|kadan|due|pending|order|ordered) /)) return { kind: 'payment', sure: true, ledger: { name: 'Purchases', under: 'Purchase Accounts' } };
    if (onlyGoods) return { kind: 'purchase', sure: true, ...(r.mode === 'cash' ? {} : { needsParty: true }) };
    // "bought chairs 4000": what was bought is named, so is it an asset, an expense or goods to sell? Not guessed
    // unless it was paid for (then the words name the expense, as with any payment).
    if (!outMoney && !r.mode) return { kind: 'purchase', sure: false, hold: ['LEDGER_UNCLEAR'] };
  }

  // ---- money in / out
  const dir = r.direction ?? (inMoney && !outMoney ? 'in' : outMoney && !inMoney ? 'out' : null);
  const kind: VoucherKind = dir === 'in' ? 'receipt' : 'payment';
  if (is(/ (refund|refunded) /)) return { kind, sure: dir !== null, payFor: dir === 'in' ? 'supplier' : 'customer', needsParty: true };
  if (is(/ loan /)) {
    if (is(/ emi /)) return { kind, sure: dir !== null, hold: ['LEDGER_UNCLEAR'] }; // how much is interest is not in the words
    const back = is(/ (repaid|repayment|returned|back|closed) /);
    const owed = dir === 'in' ? !back : back; // borrowed (or a borrowed loan given back); else lent
    return { kind, sure: dir !== null, needsParty: true, ledger: { name: '{party} Loan A/c', under: owed ? 'Loans (Liability)' : 'Current Assets', party: true } };
  }
  if (dir === 'out' && !r.head) {
    const tax = TAXES.find(([re]) => re.test(t));
    if (tax && words(r.purpose).every((w) => EMPTY_WORDS.has(w) || /^(gst|tds|epf|pf|esi|challan|advance|income|tax)$/.test(w))) return { kind, sure: true, ledger: tax[1] };
  }
  if (r.advance) return { kind, sure: dir !== null, needsParty: true };
  // "against previous bill", "balance", "final settlement": it pays off the party's account.
  const settling = is(/ (balance|bal|settlement|settled|pending|due|dues|remaining|final|part payment|full payment|baaki|meedhi|meethi) | (against|towards|for) (the |his |their )?(previous|old|earlier|last|pending)? ?(bills?|invoices?) | (previous|old) (bills?|invoices?) /);
  if (settling && dir && !r.head && words(r.purpose).every((w) => EMPTY_WORDS.has(w))) return { kind, sure: true, payFor: dir === 'in' ? 'customer' : 'supplier', needsParty: true };
  // An expense named with no "paid" ("rent 8000", "petrol 500 cash") is still an expense.
  const sure = dir !== null || (!!r.head && r.head.under === EXPENSES && !inMoney);
  return { kind, sure };
}

const words = (s: string | null) => (s ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
