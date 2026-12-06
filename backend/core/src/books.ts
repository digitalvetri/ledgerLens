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
