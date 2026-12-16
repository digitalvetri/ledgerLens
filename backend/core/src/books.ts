/**
 * "Paid via" account assignment for single-entry books (master prompt §5.3). Pure: no DB, no I/O.
 * Order: (1) cash → the Cash account; (2) last-4 digits of the client's own side (or the text's bankHint) match a
 * bank account; (3) bank name matches exactly one bank account; (4) null ("Not known yet").
 */
import type { TextMode } from './text-entry';

export interface BookAccount {
  id: string;
  kind: 'bank' | 'cash';
  bankName: string | null;
  accountMasked: string | null;
  last4: string | null;
  nickname?: string | null;
  accountType?: 'current' | 'savings' | null;
  calledAs?: string | null;
  archived?: boolean;
}

export interface AssignInput {
  direction: 'inflow' | 'outflow' | 'unknown';
  textMode?: TextMode | null;
  payMode?: 'cash' | 'upi' | 'card' | 'bank_transfer' | 'cheque' | 'unknown' | null;
  payerAccountMasked?: string | null;
  payeeAccountMasked?: string | null;
  payerBank?: string | null;
  payeeBank?: string | null;
  bankHint?: { bankName: string | null; last4: string | null } | null;
}

/**
 * Canonical short code → aliases (lowercase, words separated by single spaces). Longest alias wins, so
 * "state bank of india" → sbi beats "bank of india" → boi. Shared with the text parser.
 */
export const BANK_ALIASES: Readonly<Record<string, readonly string[]>> = {
  sbi: ['sbi', 'state bank of india', 'state bank'],
  hdfc: ['hdfc', 'hdfc bank'],
  icici: ['icici', 'icici bank'],
  axis: ['axis', 'axis bank'],
  kotak: ['kotak', 'kotak mahindra'],
  canara: ['canara', 'canara bank'],
  indian: ['indian bank'],
  iob: ['iob', 'indian overseas', 'indian overseas bank'],
  boi: ['boi', 'bank of india'],
  cbi: ['central bank of india', 'central bank'],
  pnb: ['pnb', 'punjab national', 'punjab national bank'],
  bob: ['bob', 'bank of baroda', 'baroda'],
  union: ['union bank', 'union bank of india', 'ubi'],
  idbi: ['idbi', 'idbi bank'],
  yes: ['yes bank'],
  federal: ['federal', 'federal bank'],
  kvb: ['kvb', 'karur vysya', 'karur vysya bank'],
  tmb: ['tmb', 'tamilnad mercantile', 'tamilnad mercantile bank'],
  cub: ['cub', 'city union', 'city union bank'],
  indusind: ['indusind', 'indusind bank'],
  idfc: ['idfc', 'idfc first', 'idfc first bank'],
};

const ALIAS_LIST: { alias: string; code: string; re: RegExp }[] = Object.entries(BANK_ALIASES)
  .flatMap(([code, aliases]) => aliases.map((alias) => ({ alias, code })))
  .sort((a, b) => b.alias.length - a.alias.length)
  .map(({ alias, code }) => ({
    alias,
    code,
    re: new RegExp(`(?<![a-z0-9])${alias.replace(/ /g, '\\s+')}(?![a-z0-9])`),
  }));

/** First bank mentioned in free text (already lowercased) → canonical code, e.g. "paid via hdfc rtgs" → 'hdfc'. */
export function findBankInText(lower: string): string | null {
  let best: { code: string; at: number; len: number } | null = null;
  for (const a of ALIAS_LIST) {
    const m = a.re.exec(lower);
    if (m && (!best || m.index < best.at || (m.index === best.at && m[0].length > best.len)))
      best = { code: a.code, at: m.index, len: m[0].length };
  }
  return best?.code ?? null;
}

const NAME_NOISE = /\b(bank|ltd|limited|the|pvt|private)\b/g;

/** 'State Bank of India' → 'sbi', 'HDFC Bank' → 'hdfc', 'ICICI Bank Ltd' → 'icici'. Unknown banks → cleaned name. */
export function normalizeBankName(s: string | null | undefined): string | null {
  if (s == null) return null;
  const clean = String(s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!clean) return null;
  for (const a of ALIAS_LIST) if (a.re.test(clean)) return a.code;
  const rest = clean.replace(NAME_NOISE, ' ').replace(/\s+/g, ' ').trim();
  return rest || null;
}

/** "XXXXXX4417" / "A/c ****4417" / "4417" → '4417'. Fewer than 4 digits → null. */
export function last4Of(masked: string | null | undefined): string | null {
  if (masked == null) return null;
  const digits = String(masked).replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

const accLast4 = (a: BookAccount) => (a.last4 && /^\d{4}$/.test(a.last4) ? a.last4 : last4Of(a.accountMasked ?? a.last4));

function uniqueIds(accts: BookAccount[]): string[] {
  return [...new Set(accts.map((a) => a.id))];
}

/** "Current" / "savings", as the account's nickname or name says it; null when neither (or both) is said. */
export function accountTypeOf(s: string | null | undefined): 'current' | 'savings' | null {
  const c = /\bcurrent\b/i.test(s ?? ''), v = /\b(savings?|sb)\b/i.test(s ?? '');
  return c === v ? null : c ? 'current' : 'savings';
}

/** The client's own accounts a message names by their last digits or by what the client calls them. */
export interface OwnAccount { id: string; bankName: string | null; last4: string | null; calledAs?: string | null; accountType?: 'current' | 'savings' | null }

const BANK_PATTERN = Object.values(BANK_ALIASES).flat().sort((a, b) => b.length - a.length).join('|');
/**
 * The message (in plain words) with each own account it names replaced by a word of its own ("ownbanka"), so its
 * digits are never taken for an amount nor its name for a person. Null when it names none. An account is named by its
 * last 4 digits next to a bank's name or "account" ("canara 1234", "a/c 1234"), by what the client calls it followed
 * by "account" ("shop account"), or by a bank's name only this account has. Digits or names two accounts share mark neither.
 */
export function markOwnAccounts(text: string, accounts: readonly OwnAccount[]): { text: string; ids: Record<string, string> } | null {
  const list = accounts.slice(0, 26);
  const word = (i: number) => `ownbank${String.fromCharCode(97 + i)}`;
  const ids: Record<string, string> = {};
  let s = text;
  const put = (i: number) => { ids[word(i)] = list[i]!.id; return ` ${word(i)} `; };
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const low = (x: string | null | undefined) => (x ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  for (const l4 of new Set(list.map((a) => a.last4).filter((x): x is string => !!x && /^\d{4}$/.test(x)))) {
    const names = [...new Set(list.map((a) => low(a.bankName)).filter((x) => x.length >= 3))].map(esc);
    const re = new RegExp(`(?<![a-z0-9])(?:(${[...names, BANK_PATTERN].join('|')})\\s+(?:bank\\s+)?)?(?:(current|savings?|sb)\\s+)?((?:bank\\s+)?(?:account|a\\/c|acct?|ac)\\s*(?:no\\.?|number)?)?\\s*(ending(?:\\s+(?:in|with))?)?\\s*[:#-]?\\s*([x*]+)?${l4}(?![\\d]|[.,]\\d)(\\s+(?:account|a\\/c))?`, 'g');
    s = s.replace(re, (m: string, bank?: string, _t?: string, acc?: string, ending?: string, x?: string, after?: string) => {
      if (!bank && !acc && !ending && !x && !after) return m;
      const hits = list.map((a, i) => ({ a, i })).filter(({ a }) => a.last4 === l4 && (!bank || low(a.bankName) === low(bank) || normalizeBankName(a.bankName) === normalizeBankName(bank)));
      return hits.length === 1 ? put(hits[0]!.i) : m;
    });
  }
  // "Shop bank 1234": the account's own last digits after its name are not an amount.
  const ownNo = (a: OwnAccount) => (/^\d{4}$/.test(a.last4 ?? '') ? `(?:\\s*[:#-]?\\s*[x*]*${a.last4}(?![\\d]|[.,]\\d))?` : '');
  const called = list.map((a, i) => ({ i, n: low(a.calledAs).replace(/\s+(account|a\/c|ac|bank)$/, '') })).filter(({ n }) => n.length >= 3 && !/^(current|savings?|sb|bank|account|cash|my|own|our)$/.test(n));
  for (const { i, n } of [...called].sort((a, b) => b.n.length - a.n.length)) {
    if (called.filter((x) => x.n === n).length > 1) continue;
    s = s.replace(new RegExp(`(?<![a-z0-9])${esc(n)}\\s+(?:bank\\s+)?(?:account|a\\/c|acct?|ac|bank)(?![a-z])${ownNo(list[i]!)}`, 'g'), () => put(i));
  }
  list.forEach((a, i) => {
    const n = low(a.bankName);
    if (!/ bank$/.test(n) || findBankInText(n) || list.filter((x) => low(x.bankName) === n).length > 1) return;
    s = s.replace(new RegExp(`(?<![a-z0-9])${esc(n)}(?:\\s+account)?(?![a-z0-9])${ownNo(a)}`, 'g'), () => put(i));
  });
  return Object.keys(ids).length ? { text: s.replace(/\s+/g, ' ').trim(), ids } : null;
}

/**
 * The name read as a person is really one of the client's own accounts, as the message says it ("from Vetri bank"
 * read as "Vetri"). Only when the words "bank" / "account" follow the name: a customer may have the same name.
 */
export function isOwnAccountName(name: string | null | undefined, text: string, accounts: readonly OwnAccount[]): boolean {
  const bare = (x: string | null | undefined) => (x ?? '').toLowerCase().replace(/\s+/g, ' ').trim().replace(/\s+(account|a\/c|acct?|bank)$/, '');
  const n = bare(name);
  if (n.length < 3 || !accounts.some((a) => bare(a.calledAs) === n || bare(a.bankName) === n)) return false;
  return new RegExp(`(?<![a-z0-9])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')}\\s+(?:bank|account|a\\/c|acct?)(?![a-z])`).test(text.toLowerCase());
}

/**
 * The client's own account a message means by its bank and / or kind ("HDFC savings", "my current account"); null
 * when it is none of them or could be more than one. An account at the named bank whose kind is not recorded is taken
 * only when it is the client's only account there.
 */
export function ownBankAccount(
  accounts: readonly { id: string; kind: string; bankName: string | null; nickname?: string | null; accountType?: 'current' | 'savings' | null; archived?: boolean }[],
  want: { id?: string | null; bank?: string | null; type?: 'current' | 'savings' | null },
): string | null {
  const at = accounts.filter((a) => a.kind === 'bank' && !a.archived && (!want.bank || normalizeBankName(a.bankName) === want.bank));
  if (want.id) return accounts.some((a) => a.id === want.id && a.kind === 'bank' && !a.archived) ? want.id : null;
  if (!want.bank && !want.type) return null;
  if (!want.type) return at.length === 1 ? at[0]!.id : null;
  const typeOf = (a: (typeof at)[number]) => a.accountType ?? accountTypeOf(`${a.nickname ?? ''} ${a.bankName ?? ''}`);
  const hit = at.filter((a) => typeOf(a) === want.type);
  if (hit.length) return hit.length === 1 ? hit[0]!.id : null;
  return want.bank && at.length === 1 && typeOf(at[0]!) === null ? at[0]!.id : null;
}

export function assignAccount(input: AssignInput, accounts: BookAccount[]): string | null {
  const live = accounts.filter((a) => !a.archived);

  // (1) cash
  if (input.textMode === 'cash' || input.payMode === 'cash') {
    const cash = live.find((a) => a.kind === 'cash') ?? accounts.find((a) => a.kind === 'cash');
    return cash?.id ?? null;
  }

  const banks = live.filter((a) => a.kind === 'bank');
  if (!banks.length) return null;

  const ownMasked =
    input.direction === 'outflow'
      ? [input.payerAccountMasked]
      : input.direction === 'inflow'
        ? [input.payeeAccountMasked]
        : [input.payerAccountMasked, input.payeeAccountMasked];
  const ownBanks =
    input.direction === 'outflow'
      ? [input.payerBank]
      : input.direction === 'inflow'
        ? [input.payeeBank]
        : [input.payerBank, input.payeeBank];
  const hintBank = input.bankHint?.bankName ?? null;

  const allNames = [...ownBanks, hintBank].map(normalizeBankName).filter((x): x is string => !!x);

  // (2) last-4 — own side first, then the text's hint
  const last4Groups = [ownMasked.map(last4Of), [last4Of(input.bankHint?.last4)]];
  for (const group of last4Groups) {
    const l4 = new Set(group.filter((x): x is string => !!x));
    if (!l4.size) continue;
    let hits = banks.filter((a) => {
      const x = accLast4(a);
      return x != null && l4.has(x);
    });
    if (uniqueIds(hits).length > 1 && allNames.length) {
      const narrowed = hits.filter((a) => allNames.includes(normalizeBankName(a.bankName) ?? ''));
      if (narrowed.length) hits = narrowed;
    }
    const ids = uniqueIds(hits);
    if (ids.length === 1) return ids[0]!;
  }

  // (3) bank name — own side first, then the hint; must match exactly one account
  const nameGroups = [ownBanks.map(normalizeBankName), [normalizeBankName(hintBank)]];
  for (const group of nameGroups) {
    const names = new Set(group.filter((x): x is string => !!x));
    if (!names.size) continue;
    const ids = uniqueIds(banks.filter((a) => names.has(normalizeBankName(a.bankName) ?? '')));
    if (ids.length === 1) return ids[0]!;
  }

  return null;
}
