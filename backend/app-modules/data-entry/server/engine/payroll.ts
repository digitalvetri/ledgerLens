/**
 * Payroll engine — pure (no database). Everything a payroll file or a month's processing needs decided by fixed rules:
 *
 *   1. what a column heading is (Basic, HRA, Employer PF, Net pay, Days present, PAN, …)
 *   2. what kind of sheet a table is (employee master, salary structure, attendance register, salary register),
 *      the payroll month it is for, and its employee rows — never inventing a value that is not in the file
 *   3. one employee's payslip from salary structure × attendance × statutory settings (method B)
 *   4. a finished register's own figures checked (earnings = gross, gross − deductions = net) (method A)
 *   5. the ONE consolidated salary voucher for the month from the run's lines and the pay heads' ledgers
 *
 * Amounts are integer paise.
 */

export type HeadType = 'earning' | 'deduction' | 'employer_contribution';
export type CalcType = 'attendance' | 'flat' | 'percent_of_basic' | 'percent_of_gross' | 'overtime_hourly';
export type Statutory = 'pf' | 'esi' | 'pt' | 'income_tax' | null;

export interface LedgerSpec {
  name: string;
  group: string;
  /** other names the same ledger goes by in an existing chart of accounts */
  also?: string[];
}

export interface Component {
  key: string;
  label: string;
  headType: HeadType;
  calc: CalcType;
  statutory: Statutory;
  /** expense ledger (earnings, employer contributions) or liability / asset ledger (deductions) */
  ledger: LedgerSpec;
  /** employer contributions: the liability it is owed on */
  payable?: LedgerSpec;
  match: RegExp;
}

const EXP = 'Indirect Expenses';
const SALARY: LedgerSpec = { name: 'Salary', group: EXP, also: ['Salaries', 'Salary & Wages', 'Salaries & Wages', 'Salary and Wages', 'Wages', 'Staff Salary'] };
const PF_PAYABLE: LedgerSpec = { name: 'PF Payable', group: 'Duties & Taxes', also: ['Provident Fund Payable', 'EPF Payable', 'PF Payable A/c'] };
const ESI_PAYABLE: LedgerSpec = { name: 'ESI Payable', group: 'Duties & Taxes', also: ['ESIC Payable', 'ESI Payable A/c'] };

/** Order matters: employer contributions before the employee's own PF / ESI; specific allowances before "allowance". */
export const COMPONENTS: Component[] = [
  { key: 'employer_pf', label: 'Employer PF', headType: 'employer_contribution', calc: 'percent_of_basic', statutory: 'pf',
    ledger: { name: 'Employer PF Contribution', group: EXP, also: ['PF Employer Contribution', "Employer's Contribution to PF", 'Contribution to PF'] }, payable: PF_PAYABLE,
    match: /\b(employer|er|company|mgmt|management)\b.*\b(pf|epf|eps|provident)\b|\b(pf|epf|provident)\b.*\b(employer|er)\b|^eps$|\beps\b|\bedli\b|pf admin|admin charge/ },
  { key: 'employer_esi', label: 'Employer ESI', headType: 'employer_contribution', calc: 'percent_of_gross', statutory: 'esi',
    ledger: { name: 'Employer ESI Contribution', group: EXP, also: ['ESI Employer Contribution', "Employer's Contribution to ESI", 'Contribution to ESI'] }, payable: ESI_PAYABLE,
    match: /\b(employer|er|company|mgmt|management)\b.*\b(esi|esic)\b|\b(esi|esic)\b.*\b(employer|er)\b/ },
  { key: 'salary', label: 'Salary', headType: 'earning', calc: 'attendance', statutory: null, ledger: SALARY, match: /^(salary|wages|monthly salary|salary amount|fixed salary|consolidated (pay|salary))$/ },
  { key: 'basic', label: 'Basic', headType: 'earning', calc: 'attendance', statutory: null, ledger: SALARY, match: /^basic\b|\bbasic (pay|salary|wage|wages)\b|^basic$/ },
  { key: 'da', label: 'Dearness Allowance', headType: 'earning', calc: 'attendance', statutory: null, ledger: SALARY, match: /^da$|\bdearness\b|\bvda\b/ },
  { key: 'hra', label: 'HRA', headType: 'earning', calc: 'attendance', statutory: null,
    ledger: { name: 'House Rent Allowance', group: EXP, also: ['HRA'] }, match: /\bhra\b|\bh r a\b|house rent/ },
  { key: 'conveyance', label: 'Conveyance Allowance', headType: 'earning', calc: 'attendance', statutory: null,
    ledger: { name: 'Conveyance Allowance', group: EXP, also: ['Conveyance', 'Transport Allowance'] }, match: /conveyance|\bconv\b|transport (allow|allowance)/ },
  { key: 'special', label: 'Special Allowance', headType: 'earning', calc: 'attendance', statutory: null,
    ledger: { name: 'Special Allowance', group: EXP }, match: /special|\bspl\b/ },
  { key: 'overtime', label: 'Overtime', headType: 'earning', calc: 'flat', statutory: null,
    ledger: { name: 'Overtime Wages', group: EXP, also: ['Overtime', 'OT Wages'] }, match: /^(ot|overtime)( (amount|amt|pay|wages|earnings))?$|overtime (amount|amt|pay|wages)|^ot (amount|amt|pay|wages)$/ },
  { key: 'bonus', label: 'Bonus', headType: 'earning', calc: 'flat', statutory: null,
    ledger: { name: 'Bonus', group: EXP, also: ['Bonus & Incentives', 'Staff Bonus'] }, match: /bonus|ex ?gratia/ },
  { key: 'incentive', label: 'Incentive', headType: 'earning', calc: 'flat', statutory: null,
    ledger: { name: 'Incentives', group: EXP, also: ['Incentive', 'Bonus & Incentives', 'Commission to Staff'] }, match: /incentive|commission|performance pay/ },
  { key: 'reimbursement', label: 'Reimbursement', headType: 'earning', calc: 'flat', statutory: null,
    ledger: { name: 'Staff Reimbursements', group: EXP, also: ['Reimbursements', 'Reimbursement'] }, match: /reimburs/ },
  { key: 'arrears', label: 'Arrears', headType: 'earning', calc: 'flat', statutory: null, ledger: SALARY, match: /arrear/ },
  { key: 'other_allowance', label: 'Other Allowances', headType: 'earning', calc: 'attendance', statutory: null,
    ledger: { name: 'Other Allowances', group: EXP, also: ['Allowances', 'Staff Allowances'] },
    match: /allowance|\ballow\b|medical|washing|\blta\b|leave travel|city compens|\bcca\b|food|meal|phone|mobile|internet|education/ },
  { key: 'pf', label: 'Employee PF', headType: 'deduction', calc: 'percent_of_basic', statutory: 'pf', ledger: PF_PAYABLE,
    match: /^(employee |ee |emp )?(pf|epf|provident fund)( (deduction|ded|contribution|amt|amount|12))?$|\b(employee|ee)\b.*\b(pf|epf)\b|^pf\b|\bepf\b|provident fund/ },
  { key: 'vpf', label: 'Voluntary PF', headType: 'deduction', calc: 'flat', statutory: null, ledger: PF_PAYABLE, match: /\bvpf\b|voluntary pf/ },
  { key: 'esi', label: 'Employee ESI', headType: 'deduction', calc: 'percent_of_gross', statutory: 'esi', ledger: ESI_PAYABLE,
    match: /^(employee |ee |emp )?(esi|esic)( (deduction|ded|contribution|amt|amount))?$|\b(employee|ee)\b.*\b(esi|esic)\b|^esi\b|\besic\b/ },
  { key: 'pt', label: 'Professional Tax', headType: 'deduction', calc: 'flat', statutory: 'pt',
    ledger: { name: 'Professional Tax Payable', group: 'Duties & Taxes', also: ['PT Payable', 'Professional Tax'] }, match: /professional tax|prof(\.|essional)? ?tax|^p ?tax$|^pt$/ },
  { key: 'tds', label: 'TDS', headType: 'deduction', calc: 'flat', statutory: 'income_tax',
    ledger: { name: 'TDS on Salary Payable', group: 'Duties & Taxes', also: ['TDS Payable', 'TDS on Salary', 'TDS Payable - Salary'] }, match: /\btds\b|income tax|^it$|^i ?tax$/ },
  { key: 'lwf', label: 'Labour Welfare Fund', headType: 'deduction', calc: 'flat', statutory: null,
    ledger: { name: 'LWF Payable', group: 'Duties & Taxes', also: ['Labour Welfare Fund Payable'] }, match: /\blwf\b|labour welfare|labor welfare/ },
  { key: 'advance', label: 'Salary Advance Recovery', headType: 'deduction', calc: 'flat', statutory: null,
    ledger: { name: 'Salary Advance', group: 'Current Assets', also: ['Staff Advance', 'Advance to Staff', 'Salary Advances', 'Loans to Staff'] }, match: /advance|loan|recovery|\bemi\b/ },
  { key: 'other_deduction', label: 'Other Deductions', headType: 'deduction', calc: 'flat', statutory: null,
    ledger: { name: 'Other Salary Deductions', group: 'Current Liabilities' }, match: /deduction|\bded\b|fine|penalty|canteen|mess|other ded/ },
];
export const COMPONENT_BY_KEY = new Map(COMPONENTS.map((c) => [c.key, c]));
export const SALARY_PAYABLE: LedgerSpec = { name: 'Salary Payable', group: 'Current Liabilities', also: ['Salaries Payable', 'Salary Payable A/c', 'Wages Payable', 'Outstanding Salary'] };

// ── Column headings ──────────────────────────────────────────────────

export type FieldKey =
  | 'code' | 'name' | 'serial' | 'father' | 'doj' | 'dol' | 'department' | 'designation' | 'employment_type' | 'pan' | 'bank_account'
  | 'ifsc' | 'bank_name' | 'uan' | 'esi_number' | 'effective_from' | 'month' | 'payment_status' | 'payment_date' | 'payment_ref'
  | 'working_days' | 'present_days' | 'paid_leave' | 'unpaid_leave' | 'lop_days' | 'holidays' | 'overtime_hours' | 'payable_days'
  | 'gross' | 'total_deductions' | 'total_employer' | 'net' | 'ctc' | 'remarks' | 'ignore';

export const norm = (h: string) => h.normalize('NFKC').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Non-money / total columns, tried before pay components. */
const FIELDS: [FieldKey, RegExp][] = [
  ['serial', /^(s ?no|sl ?no|sr ?no|serial( no)?|sno|#)$/],
  // wage bases and other working columns that are not money paid or deducted
  ['ignore', /\b(pf|epf|esi|esic|pt) ?(wage|wages|gross|salary|base|basic)\b|wage ?base|^rate( per day)?$|per day|daily (rate|wage)|^signature|^sign$/],
  ['code', /^(emp(loyee)?|staff|worker) ?(id|code|no|number)$|^(id|code|emp ?no|ecode|e code|token( no)?|ticket no)$/],
  ['father', /father|husband|guardian/],
  ['name', /^(emp(loyee)?|staff|worker)? ?name( of (the )?(employee|staff|worker))?$|^name$|^employee$/],
  ['esi_number', /\b(esi|esic)\b.*\b(no|number|ip|insurance)\b|insurance no|^ip ?(no|number)$/],
  ['uan', /\buan\b/],
  ['pan', /^pan( (no|number|card))?$|\bpan no\b/],
  ['ifsc', /ifsc/],
  ['bank_account', /(bank )?(a ?c|account|acct) ?(no|number)|bank account/],
  ['bank_name', /^bank( name)?$/],
  ['doj', /join|\bdoj\b|date of appointment/],
  ['dol', /date of leaving|leaving date|\bdol\b|reliev|\bexit\b|resign|separation|last working/],
  ['department', /dept|department|division|section/],
  ['designation', /designation|^role$|position|^grade$|job title/],
  ['employment_type', /(employment|emp|employee|staff) ?(type|category|status)|^category$|^type$|nature of employment/],
  ['effective_from', /effective|w ?e ?f|from date|applicable from|revised from/],
  ['month', /^(month|period|pay ?period|salary month|payroll month)$/],
  ['payment_date', /(paid|payment|credit) (on|date)|date of payment/],
  ['payment_ref', /\butr\b|(transaction|txn|payment|neft|ref(erence)?) ?(id|no|number|ref)|cheque no/],
  ['payment_status', /(payment|pay|salary) ?status|^status$|^paid$/],
  ['overtime_hours', /(ot|overtime) ?(hours|hrs|hr)|^ot hrs$/],
  ['working_days', /working days|work days|total days|days in (the )?month|month days|^days$|calendar days/],
  ['payable_days', /pay(able)? days|paid days|days paid|salary days/],
  ['present_days', /^(days )?present( days)?$|present days|days worked|worked days|^attendance( days)?$|^dp$/],
  ['paid_leave', /paid leave|^pl$|^cl$|^sl$|^el$|casual leave|sick leave|earned leave|leave with pay|^leave$|^leaves$/],
  ['lop_days', /\blop\b|loss of pay|absent|^lwp$|leave without pay/],
  ['unpaid_leave', /unpaid leave/],
  ['holidays', /holiday|week ?off|weekly off|^wo$/],
  ['total_employer', /^total employer|^employer (total|cost|contribution total)$|^(total )?employer contributions?$/],
  ['ctc', /^ctc|cost to company/],
  ['net', /^net\b|net (pay|salary|payable|amount|wages)|take home|amount payable|net payable|in hand|^payable$/],
  ['total_deductions', /total ded|ded(uction)?s? total|^deductions?$|^total deductions?$|gross deduction/],
  ['gross', /^gross|total earning|earnings total|gross (salary|pay|earnings|wages)|^total (salary|pay|wages)$|^earnings$|^total$/],
  ['remarks', /remark|note|comment/],
];

export type HeaderKind = { field: FieldKey } | { component: string } | { unknown: string } | null;

/** What a column heading is. `unknown` = a column of amounts nobody recognised (decided later from the totals). */
export function classifyHeader(h: string): HeaderKind {
  const n = norm(h);
  if (!n) return null;
  for (const [f, re] of FIELDS) if (re.test(n)) return { field: f };
  // "Food deduction", "Advance recovery": a deduction word rules out every earning component.
  const deductionWord = /deduct|recover|\bded\b/.test(n);
  for (const c of COMPONENTS) if (!(deductionWord && c.headType === 'earning') && c.match.test(n)) return { component: c.key };
  return { unknown: h.trim() };
}

// ── Amounts, dates, month ────────────────────────────────────────────

/** "1,25,000.50", "₹ 1250", "(500)" → paise; "", "-" → 0; not a number → null. */
export function moneyPaise(v: string | null | undefined): number | null {
  let s = String(v ?? '').trim();
  if (!s || s === '-' || s === '--' || s === '—') return 0;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/₹|rs\.?|inr/gi, '').replace(/[,\s]/g, '');
  if (s.startsWith('-')) { neg = true; s = s.slice(1); }
  const m = /^(\d+)(?:\.(\d{1,2})\d*)?$/.exec(s);
  if (!m) return null;
  const p = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  return Number.isSafeInteger(p) ? (neg ? -p : p) : null;
}

/** Day counts may be "28", "28.5" (half days) → hundredths of a day are not kept: rounded down to whole days. */
export function dayCount(v: string | null | undefined): number | null {
  const s = String(v ?? '').trim();
  if (!s || s === '-') return null;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A date as the file wrote it → 'YYYY-MM-DD' (DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD, "5 Nov 2026", "05-Nov-26"). */
export function isoDate(v: string | null | undefined): string | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return ymd(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s);
  if (m) return ymd(year(m[3]!), +m[2]!, +m[1]!);
  m = /^(\d{1,2})[\s/-]*([a-z]{3})[a-z]*[\s/,-]*(\d{2,4})$/i.exec(s);
  if (m) {
    const mo = MONTHS.indexOf(m[2]!.toLowerCase()) + 1;
    if (mo) return ymd(year(m[3]!), mo, +m[1]!);
  }
  return null;
}
const year = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
function ymd(y: number, mo: number, d: number): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1950 || y > 2100) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Every payroll month a text names: "Salary for November 2026", "Nov-26", "11/2026", "2026-11". */
export function monthsIn(text: string): string[] {
  const out = new Set<string>();
  const t = text.toLowerCase().replace(/_/g, ' ');
  for (const m of t.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[\s'’,_/-]*(\d{4}|\d{2})\b/g)) {
    out.add(`${year(m[2]!)}-${String(MONTHS.indexOf(m[1]!) + 1).padStart(2, '0')}`);
  }
  for (const m of t.matchAll(/\b(20\d{2})[-/](0?[1-9]|1[0-2])\b(?![-/]\d)/g)) out.add(`${m[1]}-${m[2]!.padStart(2, '0')}`);
  for (const m of t.matchAll(/(?<![\d/-])(0?[1-9]|1[0-2])[-/](20\d{2})\b/g)) out.add(`${m[2]}-${m[1]!.padStart(2, '0')}`);
  return [...out];
}

// ── Sheets ───────────────────────────────────────────────────────────

export type SheetKind = 'employee_master' | 'salary_structure' | 'attendance' | 'salary_register';

export interface SheetIssue { code: string; severity: 'block' | 'warn'; message: string; row?: number }

export interface ParsedEmployee {
  row: number;
  code: string | null;
  name: string;
  fields: Partial<Record<'doj' | 'dol' | 'department' | 'designation' | 'employment_type' | 'pan' | 'bank_account' | 'ifsc' | 'uan' | 'esi_number', string>>;
}
export interface ParsedAmount { key: string; header: string; headType: HeadType; paise: number }
export interface ParsedRow extends ParsedEmployee {
  /** pay components with an amount (known components, and unknown columns once their side is proved) */
  amounts: ParsedAmount[];
  gross: number | null;
  totalDeductions: number | null;
  totalEmployer: number | null;
  net: number | null;
  effectiveFrom: string | null;
  days: { working: number | null; present: number | null; paidLeave: number | null; unpaidLeave: number | null; lop: number | null; holidays: number | null; overtimeHours: number | null; payable: number | null };
  paymentStatus: string | null;
}

export interface ParsedSheet {
  sheet: string;
  kind: SheetKind;
  headerRow: number;
  period: string | null;
  rows: ParsedRow[];
  /** the register's own "Total" row, if it has one */
  totals: { gross: number | null; deductions: number | null; employer: number | null; net: number | null } | null;
  /** headings that were not recognised (and could not be proved earning / deduction) */
  unknownColumns: string[];
  issues: SheetIssue[];
}

const MASTER: FieldKey[] = ['doj', 'dol', 'department', 'designation', 'employment_type', 'pan', 'bank_account', 'ifsc', 'uan', 'esi_number'];
const DAYS: FieldKey[] = ['working_days', 'present_days', 'paid_leave', 'unpaid_leave', 'lop_days', 'holidays', 'overtime_hours', 'payable_days'];

/** The heading row: the first row in the top 25 with a name column and at least two other recognised columns. */
export function findPayrollHeader(rows: string[][]): number | null {
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const kinds = rows[i]!.map((c) => classifyHeader(c ?? ''));
    const hasName = kinds.some((k) => k && 'field' in k && k.field === 'name');
    const known = kinds.filter((k) => k && !('unknown' in k)).length;
    if (hasName && known >= 3) return i;
  }
  return null;
}

/**
 * One table → a payroll sheet, or null when it is not one. `hint` = month from the file name / caller, used only when
 * the sheet itself does not say.
 */
export function parsePayrollSheet(sheet: string, rows: string[][], hint: { period?: string | null; fileName?: string } = {}): ParsedSheet | null {
  const h = findPayrollHeader(rows);
  if (h == null) return null;
  const headers = rows[h]!.map((c) => String(c ?? '').trim());
  const kinds = headers.map(classifyHeader);
  const col = (f: FieldKey) => kinds.findIndex((k) => k != null && 'field' in k && k.field === f);
  const compCols = kinds.map((k, i) => (k && 'component' in k ? { i, key: k.component, header: headers[i]! } : null)).filter((x): x is { i: number; key: string; header: string } => !!x);
  const unknownCols = kinds.map((k, i) => (k && 'unknown' in k ? { i, header: headers[i]! } : null)).filter((x): x is { i: number; header: string } => !!x);
  const has = (f: FieldKey) => col(f) >= 0;

  // Body rows: up to the end, skipping blanks; the "Total" row is kept apart.
  const issues: SheetIssue[] = [];
  const body: { r: string[]; rowNo: number }[] = [];
  let totalRow: string[] | null = null;
  for (let i = h + 1; i < rows.length; i++) {
    const r = rows[i]!;
    // a blank row or a Total row after the employees ends the table (signatures / notes follow)
    if (!r.some((c) => String(c ?? '').trim())) { if (body.length || totalRow) break; continue; }
    if (totalRow) break;
    const name = String(r[col('name')] ?? '').trim();
    const first = r.slice(0, Math.max(col('name'), 0) + 1).map((c) => norm(String(c ?? ''))).join(' ');
    if (/\b(grand )?total\b/.test(first) || /^total\b/.test(norm(name))) {
      totalRow = r;
      continue;
    }
    // A numeric-only column (unknown money) must hold amounts; notes / signatures below the table end it.
    if (!name && !String(r[col('code')] ?? '').trim()) continue;
    body.push({ r, rowNo: i + 1 });
  }

  // Which kind of sheet? Money columns + net → register; days → attendance; money without net → structure;
  // HR fields only → master.
  const moneyCols = compCols.length + unknownCols.filter((u) => body.some(({ r }) => (moneyPaise(r[u.i]) ?? 0) > 0)).length;
  const daysCols = DAYS.filter(has).length;
  const masterCols = MASTER.filter(has).length;
  let kind: SheetKind;
  if (moneyCols && (has('net') || (has('gross') && has('total_deductions')))) kind = 'salary_register';
  else if (daysCols >= 1 && compCols.length <= 1 && (has('present_days') || has('lop_days') || has('payable_days') || has('paid_leave'))) kind = 'attendance';
  else if (compCols.length >= 1) kind = 'salary_structure';
  else if (masterCols >= 1) kind = 'employee_master';
  else return null;

  // Payroll month: a "Month" column, the sheet title / name, else the hint.
  let period: string | null = null;
  if (kind === 'attendance' || kind === 'salary_register') {
    const inCol = has('month') ? new Set(body.flatMap(({ r }) => monthsIn(String(r[col('month')] ?? '')))) : new Set<string>();
    const above = monthsIn([sheet, ...rows.slice(0, h).flat()].join(' '));
    const found = inCol.size ? [...inCol] : above.length ? above : hint.period ? [hint.period] : monthsIn(hint.fileName ?? '');
    if (found.length === 1) period = found[0]!;
    else if (found.length > 1) issues.push({ code: 'PERIOD_AMBIGUOUS', severity: 'block', message: `The file names more than one month (${found.join(', ')}): choose the payroll month.` });
    else issues.push({ code: 'PERIOD_MISSING', severity: 'block', message: 'The payroll month is not written on the file: choose the month.' });
  }

  const at = (r: string[], f: FieldKey) => (has(f) ? String(r[col(f)] ?? '').trim() : '');
  const out: ParsedRow[] = [];
  const seen = new Map<string, number>();
  for (const { r, rowNo } of body) {
    const name = at(r, 'name');
    const code = at(r, 'code') || null;
    if (!name) {
      issues.push({ code: 'NAME_MISSING', severity: 'block', message: `Row ${rowNo}: no employee name.`, row: rowNo });
      continue;
    }
    const key = (code ?? name).toLowerCase();
    if (seen.has(key)) issues.push({ code: 'DUPLICATE_ROW', severity: 'block', message: `Row ${rowNo}: ${name}${code ? ` (${code})` : ''} appears twice (also row ${seen.get(key)}).`, row: rowNo });
    seen.set(key, rowNo);

    const fields: ParsedRow['fields'] = {};
    for (const f of MASTER) {
      const v = at(r, f);
      if (!v) continue;
      if (f === 'doj' || f === 'dol') {
        const d = isoDate(v);
        if (d) fields[f] = d;
        else issues.push({ code: 'DATE_UNREADABLE', severity: 'warn', message: `Row ${rowNo}: ${f === 'doj' ? 'joining' : 'leaving'} date "${v}" could not be read; left blank.`, row: rowNo });
      } else fields[f as Exclude<typeof f, 'doj' | 'dol'>] = f === 'pan' || f === 'ifsc' ? v.toUpperCase().replace(/\s/g, '') : v;
    }
    if (fields.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(fields.pan)) issues.push({ code: 'PAN_FORMAT', severity: 'warn', message: `Row ${rowNo}: PAN "${fields.pan}" does not look right.`, row: rowNo });
    if (fields.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(fields.ifsc)) issues.push({ code: 'IFSC_FORMAT', severity: 'warn', message: `Row ${rowNo}: IFSC "${fields.ifsc}" does not look right.`, row: rowNo });

    const amounts: ParsedAmount[] = [];
    for (const c of compCols) {
      const p = moneyPaise(r[c.i]);
      if (p == null) { issues.push({ code: 'AMOUNT_UNREADABLE', severity: 'block', message: `Row ${rowNo}: "${r[c.i]}" under ${c.header} is not an amount.`, row: rowNo }); continue; }
      if (p) amounts.push({ key: c.key, header: c.header, headType: COMPONENT_BY_KEY.get(c.key)!.headType, paise: p });
    }
    const money = (f: FieldKey) => {
      if (!has(f)) return null;
      const p = moneyPaise(r[col(f)]);
      if (p == null) issues.push({ code: 'AMOUNT_UNREADABLE', severity: 'block', message: `Row ${rowNo}: "${r[col(f)]}" under ${headers[col(f)]} is not an amount.`, row: rowNo });
      return p;
    };
    const days = (f: FieldKey) => (has(f) ? dayCount(at(r, f)) : null);
    out.push({
      row: rowNo, code, name, fields, amounts,
      gross: money('gross'), totalDeductions: money('total_deductions'), totalEmployer: money('total_employer'), net: money('net'),
      effectiveFrom: isoDate(at(r, 'effective_from')),
      days: {
        working: days('working_days'), present: days('present_days'), paidLeave: days('paid_leave'), unpaidLeave: days('unpaid_leave'),
        lop: days('lop_days'), holidays: days('holidays'), overtimeHours: days('overtime_hours'), payable: days('payable_days'),
      },
      paymentStatus: at(r, 'payment_status') || null,
    });
  }

  // The employer's PF / ESI written only on the total row: shared over the employees by their own PF / ESI (else by
  // gross), so the month's employer expense and what is owed are complete. The shares add up to exactly that total.
  if (totalRow && out.length && kind === 'salary_register') {
    for (const c of compCols) {
      if (COMPONENT_BY_KEY.get(c.key)!.headType !== 'employer_contribution' || body.some(({ r }) => String(r[c.i] ?? '').trim())) continue;
      const total = moneyPaise(totalRow[c.i]);
      if (!total || total < 0) continue;
      const own = (p: ParsedRow) => p.amounts.filter((a) => a.key === c.key.replace('employer_', '')).reduce((n, a) => n + a.paise, 0);
      const by = out.some((p) => own(p) > 0) ? own : (p: ParsedRow) => p.gross ?? 0;
      const base = out.reduce((n, p) => n + by(p), 0);
      if (base <= 0) continue;
      const sharing = out.filter((p) => by(p) > 0);
      let left = total;
      sharing.forEach((p, i) => {
        const share = i === sharing.length - 1 ? left : Math.round((total * by(p)) / base);
        left -= share;
        if (share) p.amounts.push({ key: c.key, header: c.header, headType: 'employer_contribution', paise: share });
      });
    }
  }

  // Unknown amount columns: an earning when every row's known earnings + it = gross, a deduction when known deductions
  // + it = total deductions. Otherwise left for a person (never guessed).
  const unknownColumns: string[] = [];
  for (const u of unknownCols) {
    const vals = out.map((p) => ({ p, v: moneyPaise(body.find((b) => b.rowNo === p.row)!.r[u.i]) }));
    if (vals.every(({ v }) => !v)) continue; // empty / text column (e.g. a signature column)
    if (vals.some(({ v }) => v == null)) { unknownColumns.push(u.header); continue; }
    const sum = (p: ParsedRow, t: HeadType) => p.amounts.filter((a) => a.headType === t).reduce((s, a) => s + a.paise, 0);
    const asEarning = has('gross') && vals.every(({ p, v }) => p.gross != null && sum(p, 'earning') + v! === p.gross);
    const asDeduction = has('total_deductions') && vals.every(({ p, v }) => p.totalDeductions != null && sum(p, 'deduction') + v! === p.totalDeductions);
    if (asEarning === asDeduction) { unknownColumns.push(u.header); continue; }
    const headType: HeadType = asEarning ? 'earning' : 'deduction';
    for (const { p, v } of vals) if (v) p.amounts.push({ key: `custom:${u.header}`, header: u.header, headType, paise: v });
  }
  // A plain register (Name · Gross · PF · Net) does not break the gross up: the gross itself is the salary earned.
  if (kind === 'salary_register') {
    for (const p of out) {
      if (p.gross && !p.amounts.some((a) => a.headType === 'earning')) p.amounts.push({ key: 'salary', header: headers[col('gross')] ?? 'Gross', headType: 'earning', paise: p.gross });
    }
  }
  for (const u of unknownColumns) {
    issues.push({ code: 'UNKNOWN_COLUMN', severity: kind === 'salary_register' || kind === 'salary_structure' ? 'block' : 'warn', message: `Column "${u}" is not a known salary component: tell us if it is an earning or a deduction.` });
  }

  let totals: ParsedSheet['totals'] = null;
  if (totalRow) {
    const t = (f: FieldKey) => (has(f) ? moneyPaise(totalRow![col(f)]) : null);
    totals = { gross: t('gross'), deductions: t('total_deductions'), employer: t('total_employer'), net: t('net') };
  }
  if (!out.length) issues.push({ code: 'NO_ROWS', severity: 'block', message: 'No employee rows were found under the headings.' });
  return { sheet, kind, headerRow: h + 1, period, rows: out, totals, unknownColumns, issues };
}

// ── Method A: a finished register checked ────────────────────────────

/** Each row's own arithmetic, and the rows against the register's Total line. Figures are never changed. */
export function checkRegister(s: ParsedSheet): SheetIssue[] {
  const issues: SheetIssue[] = [];
  const sum = (p: ParsedRow, t: HeadType) => p.amounts.filter((a) => a.headType === t).reduce((x, a) => x + a.paise, 0);
  const tot = { gross: 0, deductions: 0, employer: 0, net: 0 };
  for (const p of s.rows) {
    const earn = sum(p, 'earning'), ded = sum(p, 'deduction'), er = sum(p, 'employer_contribution');
    const gross = p.gross ?? earn, deductions = p.totalDeductions ?? ded;
    if (p.gross != null && earn && Math.abs(earn - p.gross) > 100) issues.push({ code: 'GROSS_MISMATCH', severity: 'block', message: `Row ${p.row} ${p.name}: earnings add up to ${rs(earn)} but gross says ${rs(p.gross)}.`, row: p.row });
    if (p.totalDeductions != null && Math.abs(ded - p.totalDeductions) > 100) issues.push({ code: 'DEDUCTIONS_MISMATCH', severity: 'block', message: `Row ${p.row} ${p.name}: deductions add up to ${rs(ded)} but total deductions says ${rs(p.totalDeductions)}.`, row: p.row });
    if (p.net != null && Math.abs(gross - deductions - p.net) > 100) issues.push({ code: 'NET_MISMATCH', severity: 'block', message: `Row ${p.row} ${p.name}: gross ${rs(gross)} − deductions ${rs(deductions)} is ${rs(gross - deductions)}, but net says ${rs(p.net)}.`, row: p.row });
    if (p.net == null) issues.push({ code: 'NET_MISSING', severity: 'block', message: `Row ${p.row} ${p.name}: no net salary.`, row: p.row });
    if (p.net != null && p.net < 0) issues.push({ code: 'NET_NEGATIVE', severity: 'block', message: `Row ${p.row} ${p.name}: net salary is negative.`, row: p.row });
    if (!earn) issues.push({ code: 'NO_EARNINGS', severity: 'block', message: `Row ${p.row} ${p.name}: no earning components — the register must show what the gross is made of.`, row: p.row });
    if (gross > 0 && deductions > gross * 0.5) issues.push({ code: 'UNUSUAL_DEDUCTION', severity: 'warn', message: `Row ${p.row} ${p.name}: deductions are more than half the gross.`, row: p.row });
    tot.gross += gross; tot.deductions += deductions; tot.employer += p.totalEmployer ?? er; tot.net += p.net ?? 0;
  }
  if (s.totals) {
    for (const k of ['gross', 'deductions', 'net'] as const) {
      const said = s.totals[k];
      if (said != null && Math.abs(said - tot[k]) > 100) issues.push({ code: 'TOTAL_MISMATCH', severity: 'block', message: `The register's total ${k} is ${rs(said)} but its rows add up to ${rs(tot[k])}.` });
    }
  }
  return issues;
}

// ── Method B: payslip from structure × attendance ────────────────────

export interface StructureLine { payHeadId: string; key: string | null; name: string; headType: HeadType; calc: CalcType | string; statutory: Statutory | string; valuePaise: number; percentBp: number }
export interface AttendanceIn { payableDays: number; presentDays: number; lopDays: number; paidLeaveDays: number; unpaidLeaveDays: number; overtimeMinutes: number }
export interface PayrollSettings {
  pf_employee_pct_bp?: number; pf_employer_pct_bp?: number; esi_employee_pct_bp?: number; esi_employer_pct_bp?: number;
  professional_tax_monthly_paise?: number;
  /** PF is worked on Basic up to this amount (0 / unset = the whole Basic) */
  pf_wage_ceiling_paise?: number;
  /** ESI applies only while monthly gross is at or below this (statutory ₹21,000) */
  esi_wage_limit_paise?: number;
}

export interface PayslipLine { payHeadId: string; name: string; headType: HeadType; amountPaise: number }

const bp = (v: number, b: number) => Math.round((v * b) / 10_000);

function statutoryRate(st: string | null | undefined, t: HeadType, s: PayrollSettings): number {
  if (st === 'pf') return (t === 'deduction' ? s.pf_employee_pct_bp : s.pf_employer_pct_bp) ?? 0;
  if (st === 'esi') return (t === 'deduction' ? s.esi_employee_pct_bp : s.esi_employer_pct_bp) ?? 0;
  return 0;
}

/**
 * One employee's month. Paid days = payable days − loss of pay (paid leave is paid). Earnings that follow attendance
 * are cut in that ratio; overtime = hourly rate × hours; PF on the Basic earned (capped by the wage ceiling if set);
 * ESI on the gross earned, only while the gross is within the ESI limit; PT from the head or the settings.
 * Missing attendance is never assumed: the employee gets a blocking issue.
 */
export function computePayslip(employee: string, structure: StructureLine[], att: AttendanceIn | null, settings: PayrollSettings): { lines: PayslipLine[]; issues: SheetIssue[] } {
  const issues: SheetIssue[] = [];
  if (!structure.length) return { lines: [], issues: [{ code: 'NO_STRUCTURE', severity: 'block', message: `${employee}: no salary structure.` }] };
  if (!att) return { lines: [], issues: [{ code: 'NO_ATTENDANCE', severity: 'block', message: `${employee}: no attendance for this month.` }] };
  if (att.payableDays <= 0) return { lines: [], issues: [{ code: 'BAD_ATTENDANCE', severity: 'block', message: `${employee}: payable days must be more than 0.` }] };
  const lop = att.lopDays;
  if (lop > att.payableDays) issues.push({ code: 'BAD_ATTENDANCE', severity: 'block', message: `${employee}: loss-of-pay days (${lop}) are more than the payable days (${att.payableDays}).` });
  if (att.presentDays + att.paidLeaveDays + lop > att.payableDays + 0.01 && att.presentDays > 0) {
    issues.push({ code: 'BAD_ATTENDANCE', severity: 'warn', message: `${employee}: present + leave + LOP (${att.presentDays + att.paidLeaveDays + lop}) is more than the payable days (${att.payableDays}).` });
  }
  const ratio = Math.max(att.payableDays - lop, 0) / att.payableDays;

  const lines: PayslipLine[] = [];
  const isBasic = (l: StructureLine) => l.key === 'basic' || (!l.key && /basic/i.test(l.name));
  // Earnings first (PF / ESI need them).
  for (const l of structure.filter((x) => x.headType === 'earning')) {
    let amt: number;
    if (l.calc === 'overtime_hourly') amt = Math.round((l.valuePaise * att.overtimeMinutes) / 60);
    else if (l.calc === 'flat' && ['bonus', 'incentive', 'reimbursement', 'arrears', 'overtime'].includes(l.key ?? '')) amt = l.valuePaise; // one-off amounts are not cut
    else amt = Math.round((l.valuePaise * ratio) / 100) * 100; // earned pay in whole rupees, as a payslip shows it
    if (amt) lines.push({ payHeadId: l.payHeadId, name: l.name, headType: 'earning', amountPaise: amt });
  }
  if (att.overtimeMinutes > 0 && !structure.some((l) => l.calc === 'overtime_hourly')) {
    issues.push({ code: 'OVERTIME_NO_RATE', severity: 'warn', message: `${employee}: ${att.overtimeMinutes / 60} overtime hours, but no hourly overtime rate in the salary structure — not paid.` });
  }
  const earnedBasic = structure.filter(isBasic).reduce((s, l) => s + (lines.find((x) => x.payHeadId === l.payHeadId)?.amountPaise ?? 0), 0);
  const gross = lines.reduce((s, l) => s + l.amountPaise, 0);
  const pfWage = settings.pf_wage_ceiling_paise ? Math.min(earnedBasic, settings.pf_wage_ceiling_paise) : earnedBasic;
  const esiLimit = settings.esi_wage_limit_paise ?? 2_100_000;

  for (const l of structure.filter((x) => x.headType !== 'earning')) {
    const rate = l.percentBp || statutoryRate(l.statutory, l.headType, settings);
    let amt: number;
    if (l.statutory === 'esi' || l.calc === 'percent_of_gross') {
      if (l.statutory === 'esi' && gross > esiLimit) continue; // above the ESI limit: not covered
      amt = Math.ceil(bp(gross, rate) / 100) * 100; // ESI is rounded up to the next rupee
    } else if (l.statutory === 'pf' || l.calc === 'percent_of_basic') {
      if (!earnedBasic) { issues.push({ code: 'NO_BASIC', severity: 'block', message: `${employee}: ${l.name} is a % of Basic, but there is no Basic.` }); continue; }
      amt = Math.round(bp(l.statutory === 'pf' ? pfWage : earnedBasic, rate) / 100) * 100; // PF in whole rupees
    } else if (l.statutory === 'pt') {
      amt = l.valuePaise || settings.professional_tax_monthly_paise || 0;
      if (!amt) issues.push({ code: 'PT_NOT_SET', severity: 'warn', message: `${employee}: Professional Tax has no amount (set it on the pay head or in Settings → Payroll).` });
    } else amt = l.valuePaise;
    if ((l.statutory === 'pf' || l.statutory === 'esi') && !rate) {
      issues.push({ code: 'RATE_NOT_SET', severity: 'block', message: `${employee}: ${l.name} has no rate (Settings → Payroll).` });
      continue;
    }
    if (amt) lines.push({ payHeadId: l.payHeadId, name: l.name, headType: l.headType as HeadType, amountPaise: amt });
  }
  const ded = lines.filter((l) => l.headType === 'deduction').reduce((s, l) => s + l.amountPaise, 0);
  if (ded > gross) issues.push({ code: 'NET_NEGATIVE', severity: 'block', message: `${employee}: deductions (${rs(ded)}) are more than the gross (${rs(gross)}).` });
  else if (gross > 0 && ded > gross * 0.5) issues.push({ code: 'UNUSUAL_DEDUCTION', severity: 'warn', message: `${employee}: deductions are more than half the gross.` });
  return { lines, issues };
}

// ── The consolidated salary voucher ──────────────────────────────────

export interface RunHeadTotal { payHeadId: string; name: string; headType: HeadType; amountPaise: number; ledgerId: string | null; payableLedgerId: string | null }

/**
 * The month's ONE salary voucher: Dr each earning's expense ledger, Dr each employer contribution's expense ledger
 * and Cr its liability, Cr each deduction's liability ledger, Cr Salary Payable with the net. A head without its
 * ledger(s) is listed, never folded into another ledger.
 */
export function salaryVoucherEntries(heads: RunHeadTotal[], salaryPayableLedgerId: string): { entries: { ledgerId: string; entryType: 'dr' | 'cr'; amountPaise: number }[]; missing: string[]; net: number } {
  const missing: string[] = [];
  const by = new Map<string, number>(); // + = Dr, − = Cr
  const add = (id: string, amt: number) => by.set(id, (by.get(id) ?? 0) + amt);
  let gross = 0, ded = 0;
  for (const h of heads) {
    if (!h.amountPaise) continue;
    if (!h.ledgerId) { missing.push(`${h.name}: no ${h.headType === 'deduction' ? 'liability' : 'expense'} ledger`); continue; }
    if (h.headType === 'earning') { add(h.ledgerId, h.amountPaise); gross += h.amountPaise; }
    else if (h.headType === 'deduction') { add(h.ledgerId, -h.amountPaise); ded += h.amountPaise; }
    else {
      if (!h.payableLedgerId) { missing.push(`${h.name}: no liability ledger for the employer's share`); continue; }
      add(h.ledgerId, h.amountPaise);
      add(h.payableLedgerId, -h.amountPaise);
    }
  }
  const net = gross - ded;
  if (net) add(salaryPayableLedgerId, -net);
  const entries = [...by].filter(([, v]) => v !== 0).map(([ledgerId, v]) => ({ ledgerId, entryType: v > 0 ? ('dr' as const) : ('cr' as const), amountPaise: Math.abs(v) }));
  return { entries, missing, net };
}

/** Last day of a 'YYYY-MM' month. */
export function monthEnd(period: string): string {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  return `${period}-${String(d).padStart(2, '0')}`;
}

export const rs = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
