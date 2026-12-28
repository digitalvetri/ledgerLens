/**
 * "I have these banks, this is my balance": the message a client sends before the regular screenshots / bills start.
 * Read by rules only (no AI): which bank and cash accounts the business has, and the balance of each on that day.
 * Works the same for a petty shop ("kaila 3000 irukku", "SBI balance 45,000") and for a company that pastes a list of
 * many accounts (several at one bank told apart by their last 4 digits, an overdraft / cash credit in minus, lakh / crore).
 * A message about money owed or paid ("balance 5000 due from Ravi", "paid 2000") is never read as this.
 */
import { BANK_ALIASES, findBankInText } from './books';

export type BankSetupLine = {
  kind: 'bank' | 'cash';
  /** The bank as the client wrote it, tidied ("SBI", "Kaveri Bank"); null when the line names no bank. */
  bank: string | null;
  last4: string | null;
  /** Balance on the message's day in paise (minus = overdrawn); null when the line only names the account. */
  balancePaise: number | null;
};

/** Money that moved or is owed: such a message is an entry (or a question), never the client's balances. */
const MONEY_MOVED = /(?<![a-z])(paid|pay|sent|send|received|receive|recd|rcvd|got|gave|given|give|spent|transferred|transfer|deposited|deposit|withdrew|withdrawn|withdraw|withdrawed|withdrawal|withdrawl|moved|move|shifted|shift|took|taken|put|credited|debited|bought|sold|purchase[ds]?|sales?|salary|rent|bill|invoice|refund|advance|emi|due|pending|outstanding|owes?|baaki|baki|bakki|remaining|kudut\w*|kodut\w*|anup\w*|anupp\w*|katti\w*|kattanum|vanth?\w*|vangi\w*)(?![a-z])/;
/** "from SBI to HDFC", "from bank to cash": money moved between accounts. */
const FROM_TO = /(?<![a-z])from(?![a-z]).*(?<![a-z])(to|into)(?![a-z])/;
/** Words that make a line a balance. */
const BALANCE = /(?<![a-z])(balance|bal|closing|opening|available|irukku|iruku|irukkudhu|irukudhu|iruppu|amount in)(?![a-z])/;
const CASH = /(?<![a-z])(cash\s+(in|on|at)\s+hand|hand\s+cash|cash\s+balance|cash\s+bal|petty\s+cash|cash\s+box|counter\s+cash|galla|kaila|kayila|kaiyila|kaiyil|cash)(?![a-z])/;
/** "I have …", "our accounts", "a/c no": the message is about the client's own accounts. */
const OWN = /(?<![a-z])(i|we)\s+(have|use|got|maintain)(?![a-z])|(?<![a-z])(my|our|accounts?|a\/c|acct|banks)(?![a-z])/;
const OVERDRAWN = /(?<![a-z])(od|cc|overdraft|cash credit|overdrawn|minus|negative)(?![a-z])/;
const NOT_A_NAME = new Set(['from', 'to', 'into', 'as', 'by', 'via', 'with', 'for', 'this', 'that', 'my', 'our', 'the', 'and', 'have', 'in', 'current', 'savings', 'saving', 'business', 'shop', 'company', 'office', 'main', 'other', 'one', 'two', 'a', 'an', 'i', 'we', 'of', 'at', 'is', 'balance', 'cash', 'od', 'cc']);
const SHORT_CODES = new Set(['sbi', 'hdfc', 'icici', 'kvb', 'tmb', 'cub', 'iob', 'boi', 'pnb', 'bob', 'idbi', 'idfc', 'cbi', 'ubi']);

const title = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** The bank a line names: a known one by its usual name ("SBI", "Axis Bank"), else "<Name> Bank" as written. */
function bankOf(line: string): string | null {
  const code = findBankInText(line);
  if (code) {
    // The longest of its names that the line holds: "city union" → "City Union Bank", "sbi" → "SBI".
    const said = [...(BANK_ALIASES[code] ?? [])].sort((a, b) => b.length - a.length).find((a) => new RegExp(`(?<![a-z0-9])${a.replace(/ /g, '\\s+')}(?![a-z0-9])`).test(line)) ?? code;
    if (!said.includes(' ') && SHORT_CODES.has(said)) return said.toUpperCase();
    return title(/bank/.test(said) ? said : `${said} bank`);
  }
  const m = /(?<![a-z])([a-z]{3,}(?:\s+[a-z]{3,})?)\s+bank(?![a-z])/.exec(line);
  if (!m) return null;
  const words = m[1]!.split(/\s+/).filter((w) => !NOT_A_NAME.has(w));
  return words.length ? title(`${words.join(' ')} bank`) : null;
}

/** Account number in the line: after "a/c", "ending", a mask (XX4821, ****4821), or a long plain number. */
function accountOf(line: string): { last4: string; text: string } | null {
  const m = /(?:a\/c|acct|acc|account|ac)\s*(?:no\.?|number|num)?\s*[:#.-]?\s*((?:[x*]+\s*)?\d(?:\d|[ -](?=\d)){3,22})(?![\d,.])/.exec(line)
    ?? /(?:ending(?:\s+with)?|last\s*4(?:\s+digits)?)\s*[:#-]?\s*(\d{4})(?!\d)/.exec(line)
    ?? /(?<![a-z\d])([x*]{2,}\s*\d{4,})(?![\d,.])/.exec(line)
    ?? /(?<![\d,.])(\d{9,18})(?![\d,.])/.exec(line);
  if (!m) return null;
  const digits = m[1]!.replace(/\D/g, '');
  return digits.length >= 4 ? { last4: digits.slice(-4), text: m[0] } : null;
}

/**
 * "SBI 4821 balance 45k", "Kaveri bank 7736": a plain 4–8 digit number right after the bank's name is its account
 * number — unless it is the line's only figure and the line gives a balance ("SBI 45000 balance": that is money).
 */
function bareAccount(line: string, bank: string | null): { last4: string; text: string } | null {
  if (!bank) return null;
  // Only right after the bank's own name ("sbi 4821", "kaveri bank 7736", "city union a/c 1190").
  const names = [...new Set([...bank.toLowerCase().split(/\s+/), 'bank'])].map((w) => w.replace(/[^a-z]/g, '')).filter(Boolean);
  const m = new RegExp(`(?<![a-z])(?:${names.join('|')})\\s+(?:a\\/c\\s+|ac\\s+|no\\.?\\s+)?(\\d{4,8})(?![\\d,.])(?!\\s*(?:k|thousand|lakhs?|lacs?|lac|l|cr|crores?)(?![a-z]))`).exec(line);
  if (!m) return null;
  const found = { last4: m[1]!.slice(-4), text: m[1]! };
  if (BALANCE.test(line) && balanceOf(line, found) == null) return null;
  return found;
}

/** "1,20,500" / "45000" / "45k" / "2.5 lakh" / "1.2 cr" / "45,000.50" → paise. */
function amountIn(s: string): number | null {
  const m = /(-)?\s*(?:rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(k|thousand|l|lakhs?|lacs?|lac|cr|crores?)?(?![a-z\d])/.exec(s);
  if (!m) return null;
  const n = Number(m[2]!.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const unit = m[3] ?? '';
  const mult = /^k|^thousand/.test(unit) ? 1e3 : /^l/.test(unit) ? 1e5 : /^cr/.test(unit) ? 1e7 : 1;
  return Math.round(n * mult * 100) * (m[1] ? -1 : 1);
}

/** The balance a line gives: the figure after the balance word (or after the account / cash words), never the account number. */
function balanceOf(line: string, account: { text: string } | null): number | null {
  const rest = account ? line.replace(account.text, ' ') : line;
  // "SBI balance 45,000", "cash in hand: 8000", "balance is rs 1.2 lakh"
  const after = /(?:balance|bal|closing|opening|available|in\s+hand|on\s+hand|hand\s+cash|petty\s+cash|cash\s+box|counter\s+cash|galla|kaila|kayila|kaiyila|kaiyil|cash)\s*(?:is|=|:|-|of|amount|as\s+on\s+today|today|now)?\s*[:=-]?\s*((?:-\s*)?(?:rs\.?|inr)?\s*\d[\d,]*(?:\.\d{1,2})?\s*(?:k|thousand|lakhs?|lacs?|lac|l|cr|crores?)?)(?![a-z\d])/.exec(rest);
  // "SBI la 45000 irukku", "Rs 45,000 balance in SBI"
  const before = /((?:-\s*)?(?:rs\.?|inr)?\s*\d[\d,]*(?:\.\d{1,2})?\s*(?:k|thousand|lakhs?|lacs?|lac|l|cr|crores?)?)\s*(?:rs\.?|rupees)?\s*(?:balance|bal|irukku|iruku|irukkudhu|irukudhu|iruppu)/.exec(rest);
  // "SBI 4821 - 45,000" (a list line: bank, account, then its money)
  const listed = account ? /(?:-|:|=|→|->)\s*((?:-\s*)?(?:rs\.?|inr)?\s*\d[\d,]*(?:\.\d{1,2})?\s*(?:k|thousand|lakhs?|lacs?|lac|l|cr|crores?)?)\s*(?:dr|cr)?\s*$/.exec(rest) : null;
  // "opening balance SBI is 60000", "balance in HDFC today: 2,000"
  const later = /(?:balance|bal|closing|opening|available)(?:\s+[a-z/.]+){1,5}?\s*(?:is|=|:|-|of)\s*((?:-\s*)?(?:rs\.?|inr)?\s*\d[\d,]*(?:\.\d{1,2})?\s*(?:k|thousand|lakhs?|lacs?|lac|l|cr|crores?)?)(?![a-z\d])/.exec(rest);
  // "opening balance city union 500", "SBI opening 5000": a bank, a balance word and one figure only — that figure.
  const figures = rest.match(/(?<![a-z\d])-?\d[\d,]*(?:\.\d{1,2})?\s*(?:(?:k|thousand|lakhs?|lacs?|lac|l|cr|crores?)(?![a-z]))?/g) ?? [];
  const only = figures.length === 1 && BALANCE.test(rest) && bankOf(rest) && !/\d\s*(?:st|nd|rd|th|%)|\d[/-]\d/.test(rest) ? figures[0] : null;
  const hit = after?.[1] ?? before?.[1] ?? later?.[1] ?? listed?.[1] ?? only;
  if (!hit) return null;
  const v = amountIn(hit);
  if (v == null) return null;
  return OVERDRAWN.test(line) && v > 0 ? -v : v;
}

/** Lower case, "₹" as "rs", and the usual misspellings of "opening balance" put right. */
const tidied = (text: string) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/₹/g, ' rs ')
  .replace(/(?<![a-z])(openning|opning|openig|openin|opeing|opneing|oppening|openings)(?![a-z])/g, 'opening')
  .replace(/(?<![a-z])(ballance|balence|balanse|balanc|balace|blance|balnce|balancee|balances|ballence)(?![a-z])/g, 'balance')
  .replace(/(?<![a-z])(starting|initial|beginning) (balance|bal)(?![a-z])/g, 'opening balance').replace(/[ \t]+/g, ' ').trim();

/** "opening balance …" in any spelling: what the business starts with, so never money that moved. */
export const saysOpeningBalance = (text: string): boolean => /(?<![a-z])opening\s+(balance|bal|amount|amt|cash)(?![a-z])|(?<![a-z])opening(?![a-z]).*(?<![a-z])(balance|bal)(?![a-z])/.test(tidied(text));

/** "opening balance hdfc 2000 cub 500": one line for each bank. */
const eachBank = (t: string, opening: boolean) =>
  opening ? t.replace(/(\d)\s+(?=([a-z][a-z ]{1,25}?)\s+(?:rs\.?\s*)?\d)/g, (m: string, d: string, words: string) => (findBankInText(words) && !BALANCE.test(words) ? `${d}\n` : m)) : t;

/**
 * The accounts and balances a message gives, or null when it is not such a message (an entry, chat, a question).
 * A line may name a bank without a balance ("I have SBI 4821"), or give a balance without a bank ("current balance
 * 45,000") — the caller decides which account that is.
 */
export function readBankSetup(text: string): BankSetupLine[] | null {
  const t = tidied(text);
  const opening = saysOpeningBalance(t);
  if (!t || t.length > 2000) return null;
  if (MONEY_MOVED.test(t) || FROM_TO.test(t)) return null;
  const hasBalance = BALANCE.test(t) || CASH.test(t);
  const hasBank = !!findBankInText(t) || /(?<![a-z])bank(?![a-z])/.test(t);
  if (!hasBalance && !(hasBank && OWN.test(t))) return null;

  // One line per account: new lines, ";", " and ", ". " or ", " before a word (never the commas inside 1,20,500).
  const parts = eachBank(t, opening).split(/\n|;|(?<![a-z])and(?![a-z])|(?<![a-z])also(?![a-z])|\.\s+|,\s+(?=[a-z])|\s+\|\s+/).map((s) => s.trim()).filter(Boolean)
    // "opening balance hdfc 2000 and cub 500": the words stand for every bank after them.
    .map((s) => (opening && !BALANCE.test(s) && !CASH.test(s) && bankOf(s) ? `opening balance ${s}` : s));
  const out: BankSetupLine[] = [];
  for (const p of parts) {
    const bank = bankOf(p);
    let account = accountOf(p) ?? bareAccount(p, bank);
    // "my opening balance in sbi account 45000": a balance is told and this is its only figure, so it is the money.
    if (account && bank && BALANCE.test(p) && /^(a\/c|acct|acc|account|ac)\s*\d{4,8}$/.test(account.text.trim()) && balanceOf(p, account) == null && balanceOf(p, null) != null) account = null;
    const isCash = !bank && !account && CASH.test(p);
    const lineHasBalance = BALANCE.test(p) || isCash || (!!account && /(?:-|:|=|→|->)\s*(?:-\s*)?(?:rs\.?|inr)?\s*\d/.test(p.replace(account.text, ' ')));
    const balancePaise = lineHasBalance ? balanceOf(p, account) : null;
    if (isCash) {
      if (balancePaise != null) out.push({ kind: 'cash', bank: null, last4: null, balancePaise });
      continue;
    }
    if (!bank && !account && balancePaise == null) continue;
    // A bare figure with no bank, account or balance word is not this ("SBI" said, "45000" alone means nothing here).
    if (!bank && !account && !BALANCE.test(p)) continue;
    out.push({ kind: 'bank', bank, last4: account?.last4 ?? null, balancePaise });
  }
  // Same account named on two lines ("I have SBI 4821" … "SBI 4821 balance 45k") → one.
  const merged: BankSetupLine[] = [];
  for (const l of out) {
    const same = merged.find((m) => m.kind === l.kind && (l.kind === 'cash' || ((m.last4 ?? l.last4) === (l.last4 ?? m.last4) && (m.bank ?? l.bank) === (l.bank ?? m.bank) && (m.balancePaise == null || l.balancePaise == null) && (!!m.bank || !!m.last4))));
    if (same) {
      same.bank ??= l.bank; same.last4 ??= l.last4; same.balancePaise ??= l.balancePaise;
    } else merged.push({ ...l });
  }
  const useful = merged.filter((l) => l.kind === 'cash' || l.bank || l.last4 || l.balancePaise != null);
  // At least one line must be about an account or give a balance; a lone bank name in chat ("going to SBI") is not.
  if (!useful.length) return null;
  if (!useful.some((l) => l.balancePaise != null || l.last4) && !OWN.test(t)) return null;
  return useful;
}
