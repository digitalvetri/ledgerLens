/**
 * A trial balance / opening-balance sheet / debtors or creditors list (Excel / CSV) → ledger-wise opening balances.
 * Pure. Figures are taken as printed; nothing is balanced by force: the caller refuses an unbalanced trial balance.
 */
import { parseInrToPaise } from './money';

export interface OpeningRow { ledger: string; group: string | null; paise: number; type: 'dr' | 'cr'; row: number }
export interface OpeningRead {
  rows: OpeningRow[];
  asOf: string | null;
  totals: { dr: number; cr: number };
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
export function groupFromName(name: string): string | null {
  const t = name.toLowerCase();
  return NAME_GROUP.find(([re]) => re.test(t))?.[1] ?? null;
}

/** "As on 31-03-2026" / "as at 31st March 2026" → '2026-03-31'. */
export function asOfDate(text: string): string | null {
  const m = /(?:as (?:on|at)|opening(?: balances?)?)\s*[:-]?\s*(\d{1,2})(?:st|nd|rd|th)?[\s./-]*([a-z]{3,9}|\d{1,2})[\s.,/-]*(\d{4})/i.exec(text);
  if (!m) return null;
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const mo = /\d/.test(m[2]!) ? Number(m[2]) : months.indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1;
  if (mo < 1 || mo > 12) return null;
  return `${m[3]}-${String(mo).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
}

export function readOpeningBalances(rows: string[][], opts: { defaultGroup?: string | null } = {}): OpeningRead {
  const issues: string[] = [];
  let headerRow: number | null = null;
  let col = { name: -1, debit: -1, credit: -1, amount: -1, drcr: -1, group: -1 };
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
    };
    if (c.name >= 0 && ((c.debit >= 0 && c.credit >= 0) || c.amount >= 0)) { headerRow = i; col = c; }
  }
  const asOf = asOfDate(rows.slice(0, Math.max(headerRow ?? 5, 5)).flat().join(' '));
  if (headerRow == null) return { rows: [], asOf, totals: { dr: 0, cr: 0 }, issues: ['No heading row with a ledger / party name and Debit + Credit (or Amount) columns'], headerRow: null };

  const out: OpeningRow[] = [];
  let context: string | null = opts.defaultGroup ?? null;
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i]!;
    const name = String(r[col.name] ?? '').trim();
    if (!name) continue;
    if (/^(grand )?total\b|^difference in (opening|trial)/i.test(name)) continue;
    const money = (c: number) => (c >= 0 ? parseInrToPaise(String(r[c] ?? '').replace(/\b(dr|cr)\b\.?/i, '')) : null);
    let dr = money(col.debit) ?? 0, cr = money(col.credit) ?? 0;
    if (col.amount >= 0 && !dr && !cr) {
      const raw = String(r[col.amount] ?? '');
      const amt = money(col.amount);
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
      continue;
    }
    const groupCell = col.group >= 0 ? String(r[col.group] ?? '').trim() : '';
    // The ledger's own name (bank, cash, furniture…) beats the heading above it; parties take the heading.
    const group = (groupCell ? groupFromHeading(groupCell) ?? groupCell : null) ?? groupFromName(name) ?? context;
    const net = dr - cr;
    if (!net) continue;
    // A bill-wise list repeats the party once per bill: one balance per party.
    const same = out.find((x) => x.ledger.toLowerCase() === name.toLowerCase());
    if (same) {
      const sum = (same.type === 'dr' ? same.paise : -same.paise) + net;
      same.paise = Math.abs(sum); same.type = sum >= 0 ? 'dr' : 'cr';
      continue;
    }
    out.push({ ledger: name, group, paise: Math.abs(net), type: net > 0 ? 'dr' : 'cr', row: i + 1 });
  }
  const totals = out.reduce((t, x) => (x.type === 'dr' ? { ...t, dr: t.dr + x.paise } : { ...t, cr: t.cr + x.paise }), { dr: 0, cr: 0 });
  return { rows: out, asOf, totals, issues, headerRow: headerRow + 1 };
}
