/**
 * A balance sheet (Excel / CSV) → the plain "Particulars, Group, Debit, Credit" lines the opening-balance reader takes.
 * Two layouts: liabilities beside assets, and one under the other. Pure. Figures are taken as printed: a total that does
 * not agree with its own lines, or an amount that cannot be read, is said in `issues`, never put right here.
 */
import { parseInrToPaise } from './money';
import { groupFromHeading } from './trial-balance';

export interface BalanceSheetRead { rows: string[][]; issues: string[] }
interface Line { name: string; cells: string[]; row: number }

const n = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const LIAB = /^((capital|equity)( and)? )?liabilities$|^sources of funds$/;
const ASSET = /^(property( and)? )?assets$|^application of funds$/;
const TOTAL = /^(grand |sub )?total\b/i;
const rs = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;

/** One printed figure: "(20,000)" and "-20,000" are minus. undefined = nothing printed; null = it cannot be read. */
export function printedAmount(cell: string): number | null | undefined {
  const s = cell.trim();
  if (!s || /^[-–—]+$|^nil$/i.test(s)) return undefined;
  const minus = /^\((.*)\)$/.exec(s);
  const p = parseInrToPaise((minus ? minus[1]! : s).replace(/\b(dr|cr)\b\.?/i, ''));
  return p == null ? (/\d/.test(s) ? null : undefined) : minus ? -Math.abs(p) : p;
}

export function balanceSheetRows(rows: string[][]): BalanceSheetRead | null {
  const cell = (r: string[] | undefined, c: number) => String(r?.[c] ?? '').trim();
  const issues: string[] = [];
  let title: string[][], liab: Line[] = [], asset: Line[] = [];

  const head = rows.slice(0, 25).findIndex((r) => r.some((c) => LIAB.test(n(String(c ?? '')))) && r.some((c) => ASSET.test(n(String(c ?? '')))));
  if (head >= 0) {
    const h = rows[head]!, L = h.findIndex((c) => LIAB.test(n(String(c ?? '')))), A = h.findIndex((c) => ASSET.test(n(String(c ?? ''))));
    const width = Math.max(...rows.map((r) => r.length));
    const side = (from: number, to: number) => rows.slice(head + 1).map((r, i) => ({ name: cell(r, from), cells: Array.from({ length: Math.max(to - from - 1, 0) }, (_, k) => cell(r, from + 1 + k)), row: head + 2 + i }));
    title = rows.slice(0, head + 1);
    liab = side(L, L < A ? A : width);
    asset = side(A, A < L ? L : width);
  } else {
    // One under the other: a heading row (Particulars … Amount), then "Liabilities" and "Assets" on lines of their own.
    const top = rows.slice(0, 25).findIndex((r) => r.some((c) => /^particulars$/.test(n(String(c ?? '')))) && r.some((c) => /^(amount|balance)( rs| inr)?$/.test(n(String(c ?? '')))));
    if (top < 0) return null;
    const at = rows[top]!.findIndex((c) => /^particulars$/.test(n(String(c ?? '')))), amount = rows[top]!.findIndex((c) => /^(amount|balance)( rs| inr)?$/.test(n(String(c ?? ''))));
    let now: Line[] | null = null;
    for (let i = top + 1; i < rows.length; i++) {
      const name = cell(rows[i], at), t = n(name.replace(/^[ivx\d]+[.)]\s*/i, ''));
      if (LIAB.test(t)) now = liab; else if (ASSET.test(t)) now = asset;
      else if (now) now.push({ name, cells: [cell(rows[i], amount)], row: i + 1 });
      else if (name) return null; // a line before either side: not this layout
    }
    if (!liab.length || !asset.length) return null;
    title = rows.slice(0, top);
  }

  const out: string[][] = [...title.map((r) => [r.map((c) => String(c ?? '')).join(' ')]), ['Particulars', 'Group', 'Debit', 'Credit']];
  for (const [lines, usual, label] of [[liab, 'cr', 'Liabilities'], [asset, 'dr', 'Assets']] as const) {
    out.push([label, '', '', '']); // the group heading of the other side ends here
    let sum = 0, party: string | null = null, group: { name: string; paise: number; sum: number } | null = null;
    const endGroup = () => { if (group && group.sum !== group.paise) issues.push(`the lines under ${group.name} add up to ${rs(group.sum)}, its total says ${rs(group.paise)}`); group = null; };
    lines.forEach((l, i) => {
      const amounts = l.cells.map(printedAmount);
      if (amounts.some((a) => a === null)) { issues.push(`${l.name || 'an amount'} (row ${l.row}): the amount cannot be read`); return; }
      const printed = amounts.flatMap((a, c) => (a == null ? [] : [{ a, c }]));
      const last = l.cells.length - 1;
      if (TOTAL.test(l.name)) {
        endGroup();
        const total = printed.at(-1)?.a;
        if (/^(grand )?total$/i.test(n(l.name)) && total != null && total !== sum) issues.push(`the ${label.toLowerCase()} add up to ${rs(sum)}, the printed total is ${rs(total)}`);
        return;
      }
      if (!l.name) return;
      const heading = groupFromHeading(l.name);
      const next = lines.slice(i + 1).find((x) => x.name);
      const inner = (x: Line | undefined) => !!x && last > 0 && !TOTAL.test(x.name) && x.cells.slice(0, last).some((c) => typeof printedAmount(c) === 'number');
      if (!printed.length) { endGroup(); party = null; out.push([l.name, '', '', '']); if (heading === 'Sundry Debtors' || heading === 'Sundry Creditors') party = heading; return; }
      const isOuter = printed.some((p) => p.c === last);
      if (last > 0 && isOuter && printed.length === 1) {
        endGroup();
        party = null;
        if (inner(next)) { // a group's total, its lines printed under it in the inner column
          group = { name: l.name, paise: printed[0]!.a, sum: 0 };
          sum += printed[0]!.a;
          out.push([l.name, '', '', '']);
          if (heading === 'Sundry Debtors' || heading === 'Sundry Creditors') party = heading;
          return;
        }
      }
      const less = /^\(?-?less\b\)?\s*[:.-]?\s*/i, add = /^add\b\s*[:.-]?\s*/i;
      const a = less.test(l.name) ? -Math.abs(printed[0]!.a) : printed[0]!.a;
      const name = l.name.replace(less, '').replace(add, '').trim();
      if (group) (group as { sum: number }).sum += a; else sum += a;
      if (!a) { out.push([name, '', '0', '']); return; }
      const dr = (usual === 'dr') === a > 0, money = (Math.abs(a) / 100).toFixed(2);
      const own = /^(net )?(profit|loss)( and loss)?( (for|of) the (year|period))?( a c| account)?$/.test(n(name)) ? 'Profit & Loss A/c' : name;
      out.push([own, party ?? '', dr ? money : '', dr ? '' : money]);
    });
    endGroup();
  }
  return { rows: out, issues };
}
