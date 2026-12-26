/**
 * A trial balance / opening-balance sheet / debtors or creditors list (Excel / CSV) → ledger-wise opening balances.
 * Pure. Figures are taken as printed; nothing is balanced by force: the caller refuses an unbalanced trial balance.
 */
import { parseInrToPaise } from './money';

export interface OpeningRow { ledger: string; group: string | null; paise: number; type: 'dr' | 'cr'; row: number }
/** One pending bill of a bill-wise debtors / creditors list, as printed (a missing date stays null). */
export interface OpeningBill { ledger: string; billRef: string; billDate: string | null; dueDate: string | null; paise: number; type: 'dr' | 'cr'; row: number }
export interface OpeningRead {
  rows: OpeningRow[];
  /** the bills behind the party balances, when the list is bill-wise (a Bill / Invoice No. column) */
  bills: OpeningBill[];
  /** ledgers listed with a group but no balance (a ledger master names every ledger the client keeps) */
  nil?: { ledger: string; group: string }[];
  asOf: string | null;
  totals: { dr: number; cr: number };
  /** ledgers printed with a balance of nothing (0, nil, -) */
  zero?: string[];
  /** rows that could not be read, in plain words */
  issues: string[];
  headerRow: number | null;
}

const n = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const PRIMARY = [
  'Capital Account', 'Current Assets', 'Current Liabilities', 'Fixed Assets', 'Investments', 'Loans (Liability)', 'Sundry Debtors',
  'Sundry Creditors', 'Sales Accounts', 'Purchase Accounts', 'Direct Expenses', 'Indirect Expenses', 'Direct Incomes', 'Indirect Incomes',
  'Duties & Taxes', 'Bank Accounts', 'Cash-in-Hand', 'Current Assets', 'Reserves & Surplus', 'Loans (Liability)', 'Unsecured Loans',
  'Deposits (Asset)', 'Provisions', 'Bank OD A/c', 'Stock-in-Hand',
];
const HEADING_ALIASES: [RegExp, string][] = [
  [/^(sundry )?debtors|trade receivables|accounts receivable/, 'Sundry Debtors'],
  [/^(sundry )?creditors|trade payables|accounts payable/, 'Sundry Creditors'],
  [/^bank accounts?$|^bank balances?$/, 'Bank Accounts'],
  [/^cash(-| )in(-| )hand$|^cash balance$/, 'Cash-in-Hand'],
  [/^(capital|capital account|owners? (capital|equity)|share capital|partners? capital)$/, 'Capital Account'],
  [/^duties (and|&) taxes$|^taxes payable$/, 'Duties & Taxes'],
  [/^fixed assets$|^property,? plant (and|&) equipment$/, 'Fixed Assets'],
  [/^(secured |unsecured )?loans( \(liability\))?$|^borrowings$/, 'Loans (Liability)'],
  [/^current liabilities$/, 'Current Liabilities'],
  [/^current assets$/, 'Current Assets'],
  [/^indirect expenses$|^administrative expenses$/, 'Indirect Expenses'],
  [/^direct expenses$/, 'Direct Expenses'],
  [/^indirect incomes?$|^other incomes?$/, 'Indirect Incomes'],
  [/^sales( accounts)?$|^revenue from operations$/, 'Sales Accounts'],
  [/^purchases?( accounts)?$/, 'Purchase Accounts'],
];
/** A ledger's group from its own name, only where the name leaves no doubt. */
const NAME_GROUP: [RegExp, string][] = [
  [/\bcash( in hand| on hand)?$|^petty cash/, 'Cash-in-Hand'],
  [/\b(bank|a\/c no|current a\/?c|savings a\/?c|\bod a\/?c)\b|\b(hdfc|icici|sbi|axis|kotak|canara|indian bank|iob|cub|kvb|tmb|yes bank|idfc|federal|union bank|bank of baroda|pnb)\b/, 'Bank Accounts'],
  [/\bcapital\b|\bdrawings\b/, 'Capital Account'],
  [/\b(cgst|sgst|igst|gst|tds|tcs|professional tax|pt payable)\b/, 'Duties & Taxes'],
  [/\b(furniture|fixtures?|machinery|vehicles?|computers?|laptops?|peripherals|buildings?|land|plant|equipments?|motor car|two wheeler|printers?|air ?conditioners?|software|accumulated depreciation|acc\.? depreciation|provision for depreciation)\b/, 'Fixed Assets'],
  [/\b(security deposit|rent(al)? deposit|deposits?\b|prepaid|advance (tax|income tax)|tds receivable|advances? to (staff|employees|suppliers?))/, 'Current Assets'],
  [/\b(outstanding (expenses|liabilit)|expenses payable|salary payable|rent payable|audit fees? payable|provision for (expenses|tax))/, 'Current Liabilities'],
  [/^profit (&|and) loss( a\/?c| account)?$|^p ?& ?l a\/?c$|^reserves? (&|and) surplus$/, 'Capital Account'],
  [/^(closing )?stock( in (hand|trade))?$|^inventor(y|ies)$/, 'Stock-in-Hand'],
  [/\b(term loan|car loan|vehicle loan|business loan|loan from (bank|nbfc))\b/, 'Loans (Liability)'],
];
/** "Sundry Debtors (see sheet)", "Sundry Creditors — as per schedule": a group total whose parties come from a list. */
export const CONTROL_ROW = /^(sundry )?(debtors|creditors|trade receivables|trade payables)\b.*\b(see|as per|schedule|annexure|list|sheet)\b/i;

export function groupFromHeading(text: string): string | null {
  const t = n(text);
  const exact = PRIMARY.find((g) => n(g) === t);
  if (exact) return exact;
  return HEADING_ALIASES.find(([re]) => re.test(t))?.[1] ?? null;
}
/** Tally's standard sub-groups → the primary group they sit under (used when the Books keep no such sub-group). */
const SUB_PARENT: [RegExp, string][] = [ // matched on the name with punctuation as spaces ("reserves surplus")
  [/^reserves? (and )?surplus$|^retained earnings$/, 'Capital Account'],
  [/^provisions?( outstanding)?$/, 'Current Liabilities'],
  [/^deposits?( assets?)?$|^loans (and )?advances( assets?)?$|^stock in hand$/, 'Current Assets'],
  [/^(secured|unsecured) loans$|^bank od( a c)?$/, 'Loans (Liability)'],
];
export function parentGroupOf(group: string): string | null {
  const t = n(group);
  return SUB_PARENT.find(([re]) => re.test(t))?.[1] ?? null;
}
export function groupFromName(name: string): string | null {
  const t = name.toLowerCase();
  return NAME_GROUP.find(([re]) => re.test(t))?.[1] ?? null;
}

/** "As on 31-03-2026" / "as at 31st March 2026" → '2026-03-31'. */
export function asOfDate(text: string): string | null {
  const m = /(?:as (?:on|at)|opening(?: balances?)?)\s*[:-]?\s*(\d{1,2})(?:st|nd|rd|th)?[\s./-]*([a-z]{3,9}|\d{1,2})[\s.,/-]*(\d{4}|\d{2}(?!\d))/i.exec(text);
  if (!m) return null;
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const mo = /\d/.test(m[2]!) ? Number(m[2]) : months.indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1;
  if (mo < 1 || mo > 12) return null;
  return `${m[3]!.length === 2 ? `20${m[3]}` : m[3]}-${String(mo).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
}

/** A printed day ("31-03-2026", "31/3/26", "2026-03-31", "31 Mar 2026") → ISO, or null (never guessed). */
export function isoDay(text: string): string | null {
  const t = text.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[\s./-]+([a-z]{3,9}|\d{1,2})[\s.,/-]+(\d{2}|\d{4})$/i.exec(t);
  if (!m) return null;
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const mo = /\d/.test(m[2]!) ? Number(m[2]) : months.indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1;
  const d = Number(m[1]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** "1-Apr-2025 to 31-Mar-2026": closing balances as on the last day of the period. */
function periodEnd(text: string): string | null {
  const d = String.raw`\d{1,2}[\s./-]+(?:[a-z]{3,9}|\d{1,2})[\s.,/-]+(?:\d{4}|\d{2})(?!\d)`;
  const m = new RegExp(`${d}\\s*(?:to|-|–)\\s*(${d})`, 'i').exec(text);
  return m ? isoDay(m[1]!) : null;
}

/**
 * Group totals printed above their own ledgers ("Sundry Debtors 1,20,000", then the customers): counting both would
 * double every balance and still agree. A heading is a total when the lines right under it add up to it, and the sheet
 * agrees without the totals. Row numbers.
 */
function groupTotals(lines: { row: number; name: string; net: number }[]): Set<number> {
  const totals = new Set<number>();
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.net || !groupFromHeading(lines[i]!.name)) continue;
    let sum = 0;
    for (let k = i + 1; k < lines.length; k++) {
      if (totals.has(lines[k]!.row)) continue;
      sum += lines[k]!.net;
      if (sum === lines[i]!.net) { totals.add(lines[i]!.row); break; }
    }
  }
  return lines.reduce((t, l) => t + (totals.has(l.row) ? 0 : l.net), 0) === 0 ? totals : new Set();
}

export function readOpeningBalances(rows: string[][], opts: { defaultGroup?: string | null } = {}): OpeningRead {
  const issues: string[] = [];
  let headerRow: number | null = null;
  let col = { name: -1, debit: -1, credit: -1, amount: -1, drcr: -1, group: -1, bill: -1, billDate: -1, due: -1 };
  for (let i = 0; i < Math.min(rows.length, 25) && headerRow == null; i++) {
    const hs = rows[i]!.map((c) => n(String(c ?? '')));
    const find = (re: RegExp) => hs.findIndex((h) => re.test(h));
    const c = {
      name: find(/^(particulars|ledger( name)?|account( name| head)?|name|party( name)?|customer( name)?|supplier( name)?|debtor|creditor|head of account)$/),
      debit: find(/^(debit|dr)( balance| amount| rs| inr)?$|closing debit|^debit balance/),
      credit: find(/^(credit|cr)( balance| amount| rs| inr)?$|closing credit|^credit balance/),
      amount: find(/^(amount|balance|closing balance|outstanding|pending|due|opening balance|balance amount|outstanding amount|pending (amt|amount)|amount due|amt due|due amount|net (payable|receivable|balance|due|outstanding)|balance due)( rs| inr| \(rs\.?\)| \(₹\))?$|^opening( balance)?( as on| as at| on)?( \d{1,2} \d{1,2} \d{2,4})?$/),
      drcr: find(/^(dr ?\/ ?cr|dr cr|type|nature|cr ?\/ ?dr)$/),
      group: find(/^(group|under|parent( group)?|account group|category)$/),
      bill: find(/^(bill|invoice|inv|ref|reference|voucher)( no| number| ref| reference| #)?$/),
      billDate: find(/^(bill|invoice|inv|voucher)( date| dt)$|^date$/),
      due: find(/^due( date| on| dt)?$/),
    };
    // Two heading rows ("Particulars | Closing Balance", then "Debit | Credit"): the closing pair, or the only pair.
    if (c.name >= 0 && c.debit < 0 && c.credit < 0) {
      const under = (rows[i + 1] ?? []).map((x) => n(String(x ?? '')));
      const drs = under.flatMap((h, k) => (/^(debit|dr)$/.test(h) ? [k] : [])), crs = under.flatMap((h, k) => (/^(credit|cr)$/.test(h) ? [k] : []));
      const closing = hs.findIndex((h) => /^closing( balance)?$/.test(h));
      const from = closing >= 0 ? closing : drs.length === 1 && crs.length === 1 ? 0 : Infinity;
      const dr = drs.find((k) => k >= from), cr = crs.find((k) => k >= from);
      if (dr != null && cr != null && !under[c.name]) { headerRow = i + 1; col = { ...c, debit: dr, credit: cr, amount: -1 }; break; }
    }
    if (c.name >= 0 && ((c.debit >= 0 && c.credit >= 0) || c.amount >= 0)) { headerRow = i; col = c; }
  }
  const top = rows.slice(0, Math.max(headerRow ?? 5, 5)).flat().join(' ');
  const asOf = asOfDate(top) ?? periodEnd(top);
  if (headerRow == null) return { rows: [], bills: [], asOf, totals: { dr: 0, cr: 0 }, issues: ['No heading row with a ledger / party name and Debit + Credit (or Amount) columns'], headerRow: null };

  const out: OpeningRow[] = [];
  const bills: OpeningBill[] = [];
  const nil: { ledger: string; group: string }[] = [];
  const zero: string[] = [];
  let context: string | null = opts.defaultGroup ?? null;
  const money = (r: string[], c: number, say = false): number | null => {
    if (c < 0) return null;
    const raw = String(r[c] ?? '').trim(), bare = raw.replace(/\b(dr|cr)\b\.?/i, '').trim(), minus = /^\((.*)\)$/.exec(bare);
    const p = parseInrToPaise(minus ? minus[1] : bare);
    if (p == null && say && /\d/.test(raw)) issues.push(`${String(r[col.name] ?? '').trim()}: the amount "${raw}" cannot be read`);
    return p != null && minus ? -Math.abs(p) : p;
  };
  const skip = (name: string) => !name || /^(grand )?total\b|^difference in (opening|trial)/i.test(name);
  const totals = col.debit >= 0 && col.credit >= 0 && !opts.defaultGroup
    ? groupTotals(rows.slice(headerRow + 1).flatMap((r, k) => {
      const name = String(r[col.name] ?? '').trim();
      return skip(name) ? [] : [{ row: headerRow! + 1 + k, name, net: (money(r, col.debit) ?? 0) - (money(r, col.credit) ?? 0) }];
    }))
    : new Set<number>();
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i]!;
    const name = String(r[col.name] ?? '').trim();
    if (skip(name)) continue;
    if (totals.has(i)) { context = groupFromHeading(name); continue; }
    const debit = money(r, col.debit, true), credit = money(r, col.credit, true);
    let dr = debit ?? 0, cr = credit ?? 0;
    if (col.amount >= 0 && !dr && !cr) {
      const raw = String(r[col.amount] ?? '');
      const amt = money(r, col.amount, true);
      if (amt) {
        const side = (col.drcr >= 0 ? String(r[col.drcr] ?? '') : '') + ' ' + raw;
        // No Dr / Cr written: a creditors list is owed (Cr), anything else is Dr; a minus figure is the other side
        // (an advance paid to a supplier is a debit).
        const usual = context === 'Sundry Creditors';
        const isCr = /\bcr\b/i.test(side) || (!/\bdr\b/i.test(side) && (amt < 0 ? !usual : usual));
        if (isCr) cr = Math.abs(amt); else dr = Math.abs(amt);
      }
    }
    if (!dr && !cr) {
      // A line with no figure: a group heading (it sets the group of the lines under it), or a nil balance.
      const g = groupFromHeading(name);
      if (g) context = g;
      // The other side of a balance sheet begins: the heading above does not reach it.
      else if (/^(((capital|equity)( and)? )?liabilities|(property( and)? )?assets)$/.test(n(name))) { context = opts.defaultGroup ?? null; continue; }
      if (!g && [col.debit, col.credit, col.amount].some((c) => c >= 0 && /^(0+(\.0+)?|nil|-+)$/i.test(String(r[c] ?? '').trim()))) zero.push(name);
      // A ledger list with a Group column: a ledger with no balance yet is still one of the client's ledgers.
      const own = col.group >= 0 ? String(r[col.group] ?? '').trim() : '';
      if (own) nil.push({ ledger: name, group: groupFromHeading(own) ?? own });
      continue;
    }
    const groupCell = col.group >= 0 ? String(r[col.group] ?? '').trim() : '';
    // The ledger's own name (bank, cash, furniture…) beats the heading above it; parties take the heading. Under a
    // debtors / creditors heading (or in a debtors / creditors list) every line is a party: a party whose name holds an
    // asset word ("Coimbatore Computers & Peripherals") stays a party, never a fixed asset.
    // A whole list of creditors / debtors (the file is that list): every name in it is that party, even one whose
    // words sound like an asset ("Coimbatore Computers & Peripherals"). A heading inside a trial balance does not
    // reach the rows after it this way: there each row's own name still decides (Bank, Cash, Furniture).
    const partyContext = context === opts.defaultGroup && (context === 'Sundry Debtors' || context === 'Sundry Creditors');
    const group = (groupCell ? groupFromHeading(groupCell) ?? groupCell : null) ?? (partyContext ? context : groupFromHeading(name) ?? groupFromName(name) ?? context);
    const net = dr - cr;
    if (!net) continue;
    const billRef = col.bill >= 0 ? String(r[col.bill] ?? '').trim() : '';
    if (billRef) bills.push({ ledger: name, billRef, billDate: col.billDate >= 0 ? isoDay(String(r[col.billDate] ?? '')) : null, dueDate: col.due >= 0 ? isoDay(String(r[col.due] ?? '')) : null, paise: Math.abs(net), type: net > 0 ? 'dr' : 'cr', row: i + 1 });
    // A bill-wise list repeats the party once per bill: one balance per party.
    const same = out.find((x) => x.ledger.toLowerCase() === name.toLowerCase());
    if (same) {
      const sum = (same.type === 'dr' ? same.paise : -same.paise) + net;
      same.paise = Math.abs(sum); same.type = sum >= 0 ? 'dr' : 'cr';
      continue;
    }
    out.push({ ledger: name, group, paise: Math.abs(net), type: net > 0 ? 'dr' : 'cr', row: i + 1 });
  }
  const sums = out.reduce((t, x) => (x.type === 'dr' ? { ...t, dr: t.dr + x.paise } : { ...t, cr: t.cr + x.paise }), { dr: 0, cr: 0 });
  return { rows: out, bills, asOf, totals: sums, issues, headerRow: headerRow + 1, nil, zero };
}
