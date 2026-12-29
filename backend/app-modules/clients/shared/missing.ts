/**
 * "What is missing" for one client: every bank line nothing explains yet, put under the paper that would explain it.
 * Pure: it only sorts and adds up what is given. Nothing is posted, matched or guessed; a name that could be two parties
 * is kept as printed.
 */
import { isChequeReturn, narrationParts, pickKnownName, purposeHead } from '@ledgerlens/core/bank-narration';
import { cashTransferKind } from '@ledgerlens/core/line-rules';
import { formatInr } from '@ledgerlens/core/money';

/** day = YYYY-MM-DD (IST) */
export interface MissingLine { id: string; day: string; dir: 'in' | 'out'; paise: number; narration: string }
export interface MissingInput {
  clientName: string;
  /** the client gives no sales invoices: receipts need only a reason */
  noSalesInvoices?: boolean;
  lines: MissingLine[];
  bills: { kind: 'sale' | 'purchase'; party: string | null; paise: number; day: string }[];
  /** money already explained, each payment once; narration = the bank's words, when it came through the bank */
  settled: { party: string | null; dir: 'in' | 'out'; paise: number; narration?: string }[];
  /** first and last day the bank statements cover */
  bankFrom: string | null;
  bankTo: string | null;
}
export interface PartyGap { party: string; moneyPaise: number; billPaise: number; shortPaise: number; lines: MissingLine[] }
export interface Missing {
  count: number; inPaise: number; outPaise: number;
  /** paid more than the bills we hold / received more than the invoices we hold */
  suppliers: PartyGap[]; customers: PartyGap[];
  /** the bills are there; which of them the money is for is not said */
  which: (PartyGap & { dir: 'in' | 'out' })[];
  expenses: { party: string; head: string; paise: number; lines: MissingLine[] }[];
  tax: MissingLine[]; cash: MissingLine[]; returned: MissingLine[]; unnamed: MissingLine[];
  salesMonths: string[]; purchaseMonths: string[];
}

/** What the page shows (made by data-entry/server/clientMissing.ts). */
export interface ClientMissing {
  missing: Missing;
  noSalesInvoices: boolean;
  companyId: string | null;
  /** opening assets less opening capital and liabilities; 0 = they agree */
  openingGapPaise: number;
  taxOver: { ledger: string; paise: number }[];
  /** what a GST return says that the Ledger does not hold */
  gst: { fileName: string; items: string[] }[];
}

/** The User login's page: the same list, with its files and questions (made by data-entry/server/ownerMissing.ts). */
export interface OwnerMissing extends ClientMissing {
  /** statements not sent, locked files, files that could not be read */
  files: { id: string; title: string; body: string; href: string }[];
  /** entries read from what was sent that wait for an answer (the bank lines listed here are not among them) */
  doubts: number;
}

const TAX = /\b(tds|tcs|gst|gstr\w*|cgst|sgst|igst|income tax|advance tax|challan|epf|esi|esic)\b/i;
const sum = (l: { paise: number }[]) => l.reduce((n, x) => n + x.paise, 0);
const DAY = 86_400_000;
const at = (d: string) => Date.parse(`${d}T00:00:00Z`);

function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let [y, m] = from.split('-').map(Number) as [number, number]; out.length < 60; m === 12 ? (y++, (m = 1)) : m++) {
    const k = `${y}-${String(m).padStart(2, '0')}`;
    if (k > to.slice(0, 7)) break;
    out.push(k);
  }
  return out;
}

export function whatIsMissing(x: MissingInput): Missing {
  const lines = [...x.lines].sort((a, b) => a.day.localeCompare(b.day));
  const out: Missing = { count: lines.length, inPaise: sum(lines.filter((l) => l.dir === 'in')), outPaise: sum(lines.filter((l) => l.dir === 'out')), suppliers: [], customers: [], which: [], expenses: [], tax: [], cash: [], returned: [], unnamed: [], salesMonths: [], purchaseMonths: [] };

  // A cheque that came back, and the deposit it undoes: together they are nothing.
  const gone = new Set<string>();
  for (const r of lines.filter((l) => l.dir === 'out' && isChequeReturn(l.narration))) {
    const dep = lines.filter((l) => l.dir === 'in' && l.paise === r.paise && !gone.has(l.id) && l.day <= r.day && at(r.day) - at(l.day) <= 10 * DAY).at(-1);
    gone.add(r.id);
    if (dep) { gone.add(dep.id); out.returned.push(dep); }
    out.returned.push(r);
  }

  const known = { in: x.bills.filter((b) => b.kind === 'sale').flatMap((b) => b.party ?? []), out: x.bills.filter((b) => b.kind === 'purchase').flatMap((b) => b.party ?? []) };
  const names = { in: [] as string[], out: [] as string[] };
  /** The party's name in the bills, else as another line already printed it (a bank cuts long names short). */
  const partyOf = (name: string, dir: 'in' | 'out') => {
    const hit = pickKnownName(name, known[dir]) ?? pickKnownName(name, names[dir]);
    if (hit) return hit;
    names[dir].push(name);
    return name;
  };
  const left = lines.filter((l) => !gone.has(l.id)).map((l) => ({ l, ...narrationParts(l.narration, x.clientName) }));
  const headOf = new Map<string, string>();
  const hear = (p: string, head: string) => headOf.set(p, headOf.has(p) && headOf.get(p) !== head ? '' : head);
  // What the payments already explained say: who was paid, and what for.
  const settled = x.settled.map((s) => {
    const n = s.narration ? narrationParts(s.narration, x.clientName) : null;
    const party = s.party ?? (n?.party ? partyOf(n.party, s.dir) : null);
    const head = s.dir === 'out' && n && party && !known.out.includes(party) ? purposeHead(n.purpose)?.name : null;
    if (head) hear(party!, head);
    return { ...s, party };
  });
  const groups = { in: new Map<string, MissingLine[]>(), out: new Map<string, MissingLine[]>() };
  const paid: { l: MissingLine; party: string; head: string | null }[] = [];
  for (const { l, party, purpose } of left) {
    if (cashTransferKind({ narration: l.narration, debitPaise: l.dir === 'out' ? l.paise : 0, creditPaise: l.dir === 'in' ? l.paise : 0 })) out.cash.push(l);
    else if (l.dir === 'out' && TAX.test(purpose)) out.tax.push(l);
    else if (!party) out.unnamed.push(l);
    else {
      const p = partyOf(party, l.dir);
      const head = l.dir === 'out' && !known.out.includes(p) ? purposeHead(purpose)?.name ?? null : null;
      if (head) hear(p, head);
      paid.push({ l, party: p, head });
    }
  }
  const costs = new Map<string, Missing['expenses'][number]>();
  for (const { l, party, head } of paid) {
    // The same payee, no words this time: what every other payment to them said it was for.
    const h = head ?? (l.dir === 'out' ? headOf.get(party) : null);
    if (h) {
      const k = `${h}|${party}`;
      const e = costs.get(k) ?? costs.set(k, { party, head: h, paise: 0, lines: [] }).get(k)!;
      e.paise += l.paise; e.lines.push(l);
    } else groups[l.dir].set(party, [...(groups[l.dir].get(party) ?? []), l]);
  }
  out.expenses = [...costs.values()].sort((a, b) => a.head.localeCompare(b.head) || b.paise - a.paise);

  for (const dir of ['out', 'in'] as const) {
    for (const [party, ls] of groups[dir]) {
      const same = (n: string | null) => !!n && pickKnownName(n, [party]) === party;
      const billPaise = sum(x.bills.filter((b) => b.kind === (dir === 'in' ? 'sale' : 'purchase') && same(b.party)));
      const moneyPaise = sum(ls) + sum(settled.filter((s) => s.dir === dir && same(s.party)));
      const gap: PartyGap = { party, moneyPaise, billPaise, shortPaise: Math.max(0, moneyPaise - billPaise), lines: ls };
      if (!gap.shortPaise) out.which.push({ ...gap, dir });
      else (dir === 'in' ? out.customers : out.suppliers).push(gap);
    }
  }
  const most = (a: PartyGap, b: PartyGap) => b.shortPaise - a.shortPaise;
  out.suppliers.sort(most); out.customers.sort(most);
  out.which.sort((a, b) => sum(b.lines) - sum(a.lines));

  if (x.bankFrom && x.bankTo) {
    const months = monthsBetween(x.bankFrom, x.bankTo);
    const lacks = (kind: 'sale' | 'purchase') => { const have = new Set(x.bills.filter((b) => b.kind === kind).map((b) => b.day.slice(0, 7))); return months.filter((m) => !have.has(m)); };
    if (!x.noSalesInvoices && (out.customers.length || out.which.some((w) => w.dir === 'in'))) out.salesMonths = lacks('sale');
    if (out.suppliers.length || out.which.some((w) => w.dir === 'out')) out.purchaseMonths = lacks('purchase');
  }
  return out;
}

// ── the message to the client ────────────────────────────────────────────
export type AskPart = 'suppliers' | 'customers' | 'which' | 'expenses' | 'tax' | 'cash' | 'unnamed' | 'months' | 'opening';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const rs = (p: number) => formatInr(p).replace(/\.00$/, '');
export const dayLabel = (d: string) => `${d.slice(8)} ${MON[Number(d.slice(5, 7)) - 1]}`;
export const monthLabel = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const said = (ls: MissingLine[]) => ls.map((l) => `${rs(l.paise)} on ${dayLabel(l.day)}`).join(', ');

/** Plain words, one numbered list; every payment with its amount and date, so an answer can be put on the right line. */
export function askText(m: Missing, parts: ReadonlySet<AskPart>, noSalesInvoices = false): string {
  const blocks: string[] = [];
  const list = (title: string, rows: string[]) => { if (rows.length) blocks.push([`${blocks.length + 1}. ${title}`, ...rows.map((r) => `• ${r}`)].join('\n')); };
  if (parts.has('suppliers')) list('Purchase bills for these payments:', m.suppliers.map((s) => `${s.party}: ${said(s.lines)}`));
  if (parts.has('customers')) list(noSalesInvoices ? 'What these receipts were for:' : 'Sales invoices for these receipts, or what they were for:', m.customers.map((s) => `${s.party}: ${said(s.lines)}`));
  if (parts.has('which')) list('Which bill or invoice each of these is for:', m.which.map((s) => `${s.party}: ${said(s.lines)}`));
  if (parts.has('expenses')) list('Bills for these expenses:', m.expenses.map((e) => `${e.party} (${e.head}): ${said(e.lines)}`));
  if (parts.has('tax')) list('Challans or details for these tax payments:', m.tax.map((l) => said([l])));
  if (parts.has('cash')) list('Cash put into or taken from the bank, and where it came from or went:', m.cash.map((l) => said([l])));
  if (parts.has('unnamed')) list('Who and what these were for:', m.unnamed.map((l) => `${said([l])} (${l.narration.slice(0, 40)})`));
  if (parts.has('months')) list('Bills we do not have for these months:', [m.salesMonths.length ? `Sales: ${m.salesMonths.map(monthLabel).join(', ')}` : '', m.purchaseMonths.length ? `Purchases: ${m.purchaseMonths.map(monthLabel).join(', ')}` : ''].filter(Boolean));
  if (parts.has('opening')) list('Opening balances:', ['Capital, loans, stock, customers who owed you and suppliers you owed on the day the accounts begin']);
  return blocks.length ? ['Please send these so we can complete your accounts:', ...blocks].join('\n\n') : '';
}

/** The bank lines a message with these parts asks about. */
export function askedIds(m: Missing, parts: ReadonlySet<AskPart>): string[] {
  const of = (p: AskPart, l: MissingLine[]) => (parts.has(p) ? l.map((y) => y.id) : []);
  return [...of('suppliers', m.suppliers.flatMap((s) => s.lines)), ...of('customers', m.customers.flatMap((s) => s.lines)), ...of('which', m.which.flatMap((s) => s.lines)), ...of('expenses', m.expenses.flatMap((s) => s.lines)), ...of('tax', m.tax), ...of('cash', m.cash), ...of('unnamed', m.unnamed)];
}

/** The same list for some days only (YYYY-MM-DD, both ends counted; empty = open). A party's bills stay those of every day. */
export function missingBetween(m: Missing, from: string, to: string): Missing {
  const within = (l: MissingLine) => (!from || l.day >= from) && (!to || l.day <= to);
  const month = (k: string) => (!from || k >= from.slice(0, 7)) && (!to || k <= to.slice(0, 7));
  const of = <T extends { lines: MissingLine[] }>(g: T[]): T[] => g.map((x) => ({ ...x, lines: x.lines.filter(within) })).filter((x) => x.lines.length);
  const out: Missing = {
    ...m, suppliers: of(m.suppliers), customers: of(m.customers), which: of(m.which), expenses: of(m.expenses).map((e) => ({ ...e, paise: sum(e.lines) })),
    tax: m.tax.filter(within), cash: m.cash.filter(within), returned: m.returned.filter(within), unnamed: m.unnamed.filter(within),
    salesMonths: m.salesMonths.filter(month), purchaseMonths: m.purchaseMonths.filter(month),
  };
  const all = [...[...out.suppliers, ...out.customers, ...out.which, ...out.expenses].flatMap((g) => g.lines), ...out.tax, ...out.cash, ...out.returned, ...out.unnamed];
  return { ...out, count: all.length, inPaise: sum(all.filter((l) => l.dir === 'in')), outPaise: sum(all.filter((l) => l.dir === 'out')) };
}
