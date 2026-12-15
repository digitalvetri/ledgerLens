/**
 * What follows a month's salary voucher (Dr salary heads / Cr Salary Payable), in this order:
 *   1. advances still open are recovered from the employees who took them   Dr Salary Payable / Cr Salary Advance
 *      (or the employee's own ledger, when the advance was booked there)
 *   2. salary paid before the payroll beyond what it owes is an advance      Dr Salary Advance / Cr Salary Payable
 *   3. "Pay from" a bank or cash: only what is still owed is paid            Dr Salary Payable / Cr Bank
 * The salary voucher itself never touches the bank, so a payment that also came in on WhatsApp or the bank statement is
 * counted once. An advance whose employee the books do not name is never taken from anybody: it stays open and is reported.
 */
import { prisma, alive } from './lib/prisma';
import { postVoucher } from './engine/posting';
import { ledgerBalances } from './engine/balances';
import { COMPONENT_BY_KEY, SALARY_PAYABLE } from './engine/payroll';

export interface PaidEmployee { name: string; netPaise: number; /** taken back in the payroll itself (an advance deduction) */ recoveredPaise: number }
export const PAYROLL_PAID = 'PAYROLL-PAID-';
const ADVANCE = COMPONENT_BY_KEY.get('advance')!.ledger;
const inr = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w.length > 1);

/** The one employee a voucher's words name: by the full name, else by a first name only one of them has. */
export function employeeNamed<T extends { name: string }>(text: string | null, staff: readonly T[]): T | null {
  const said = new Set(words(text ?? ''));
  const full = staff.filter((e) => words(e.name).length && words(e.name).every((w) => said.has(w)));
  if (full.length) {
    // "Arun Kumar" also says "Arun": the longer name is the one meant.
    const most = Math.max(...full.map((e) => words(e.name).length)), best = full.filter((e) => words(e.name).length === most);
    return best.length === 1 ? best[0]! : null;
  }
  const first = staff.filter((e) => said.has(words(e.name)[0] ?? ''));
  return first.length === 1 ? first[0]! : null;
}

/** The company's own ledger under any of its usual names; made in its usual group when `make`. */
async function ledgerOf(companyId: string, spec: { name: string; group: string; also?: string[] }, make: boolean): Promise<string | null> {
  const names = [spec.name, ...(spec.also ?? [])].map((n) => n.toLowerCase());
  const ls = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } });
  const have = names.map((n) => ls.find((l) => l.name.trim().toLowerCase() === n)).find(Boolean);
  if (have || !make) return have?.id ?? null;
  const g = (await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } })).find((x) => x.name.toLowerCase() === spec.group.toLowerCase());
  if (!g) throw new Error(`Books group "${spec.group}" not found`);
  return (await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: companyId, name: spec.name, groupId: g.id } })).id;
}
export const salaryPayableLedger = async (companyId: string) => (await ledgerOf(companyId, SALARY_PAYABLE, true))!;

/** Dr-positive balance of one ledger: today, or on a day. */
const balance = async (companyId: string, ledgerId: string, to?: string) => (await ledgerBalances(companyId, { ledgerIds: [ledgerId], ...(to ? { to } : {}) }))[0]?.closingPaise ?? 0;

/** What the vouchers naming each employee put on a ledger (Dr-positive). Payroll vouchers name nobody: they are left out. */
async function perEmployee(companyId: string, ledgerId: string, staff: readonly PaidEmployee[], upTo?: string) {
  const lines = await prisma.bookkeepingVoucherEntry.findMany({
    where: { tallyCompanyId: companyId, ledgerId, voucher: { status: 'active', voucherTypeCode: { not: 'payroll' }, ...alive } },
    select: { entryType: true, amountPaise: true, voucher: { select: { narration: true, date: true } } },
  });
  const of = new Map<string, number>();
  for (const l of lines) {
    // Given after this payroll's day: not this payroll's to recover. What was already taken back counts whenever it was.
    if (upTo && l.entryType === 'dr' && l.voucher.date > upTo) continue;
    const who = employeeNamed(l.voucher.narration, staff);
    if (who) of.set(who.name, (of.get(who.name) ?? 0) + (l.entryType === 'dr' ? 1 : -1) * Number(l.amountPaise));
  }
  return of;
}

/**
 * A salary advance kept on the employee's own ledger ("Meena"), where one given before this rule was booked. Only what the vouchers call a
 * salary or wage advance: money given for travel or purchases is settled by its own bills, never from the pay.
 */
async function ownAdvance(companyId: string, name: string, upTo: string): Promise<{ ledgerId: string; openPaise: number } | null> {
  const l = (await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true } }))
    .find((x) => words(x.name).join(' ') === words(name).join(' '));
  if (!l) return null;
  const lines = await prisma.bookkeepingVoucherEntry.findMany({
    where: { tallyCompanyId: companyId, ledgerId: l.id, voucher: { status: 'active', ...alive } },
    select: { entryType: true, amountPaise: true, voucher: { select: { narration: true, date: true } } },
  });
  let openPaise = 0;
  for (const x of lines) {
    const salary = /\b(salar(y|ies)|wages?)\b/i.test(x.voucher.narration ?? '') && /\badvance\b/i.test(x.voucher.narration ?? '');
    if (x.entryType === 'dr') { if (salary && x.voucher.date <= upTo) openPaise += Number(x.amountPaise); } else openPaise -= Number(x.amountPaise);
  }
  return openPaise > 0 ? { ledgerId: l.id, openPaise } : null;
}

/** What every posted payroll owed each employee, net. */
async function earned(companyId: string) {
  const runs = await prisma.bookkeepingPayrollRun.findMany({
    where: { tallyCompanyId: companyId, status: 'posted', ...alive },
    include: { lines: { include: { employee: { select: { name: true } } } } },
  });
  const of = new Map<string, number>();
  for (const r of runs) for (const l of r.lines) {
    const n = l.headType === 'earning' ? 1 : l.headType === 'deduction' ? -1 : 0;
    of.set(l.employee.name, (of.get(l.employee.name) ?? 0) + n * Number(l.amountPaise));
  }
  return of;
}

/** Called once the month's salary voucher is posted and its run says so. Safe to run again. */
export async function settlePayroll(companyId: string, run: { period: string; date: string; payableLedgerId: string; staff: PaidEmployee[]; payFromLedgerId?: string | null }, actor: string | null): Promise<string[]> {
  const notes: string[] = [];
  const { period, date, payableLedgerId, staff } = run;
  const post = (voucherTypeCode: string, referenceNumber: string, narration: string, dr: string, cr: string, amountPaise: number) =>
    postVoucher(companyId, { voucherTypeCode, date, referenceNumber: referenceNumber.slice(0, 60), narration, entries: [{ ledgerId: dr, entryType: 'dr', amountPaise }, { ledgerId: cr, entryType: 'cr', amountPaise }] }, actor);
  const key = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
  const done = async (ref: string) => !!(await prisma.bookkeepingVoucher.findFirst({ where: { tallyCompanyId: companyId, referenceNumber: ref.slice(0, 60), status: 'active', ...alive }, select: { id: true } }));
  const net = await earned(companyId);
  /** still owed to each employee: what the payrolls earned them less what was paid (or taken back) in their name */
  const owedTo = async () => {
    const paid = await perEmployee(companyId, payableLedgerId, staff);
    return new Map(staff.map((e) => [e.name, (net.get(e.name) ?? 0) - (paid.get(e.name) ?? 0)]));
  };

  const due = await owedTo();
  let owed = -(await balance(companyId, payableLedgerId));
  const recover = async (e: PaidEmployee, ledgerId: string, openPaise: number, tag: string) => {
    const ref = `ADVREC-${period}-${key(e.name)}${tag}`;
    const left = Math.min(await balance(companyId, ledgerId), await balance(companyId, ledgerId, date));
    const take = Math.min(openPaise, due.get(e.name) ?? 0, e.netPaise, owed, left);
    if (take <= 0 || e.recoveredPaise > 0 || (await done(ref))) return;
    await post('journal', ref, `Salary advance recovered from ${e.name} in payroll ${period}`, payableLedgerId, ledgerId, take);
    owed -= take;
    due.set(e.name, (due.get(e.name) ?? 0) - take);
    notes.push(`advance ${inr(take)} recovered from ${e.name}`);
  };
  const advance = await ledgerOf(companyId, ADVANCE, false);
  if (advance) {
    const open = await perEmployee(companyId, advance, staff, date);
    for (const e of staff) await recover(e, advance, open.get(e.name) ?? 0, '');
    const after = await perEmployee(companyId, advance, staff);
    const nobody = (await balance(companyId, advance)) - staff.reduce((n, e) => n + Math.max(after.get(e.name) ?? 0, 0), 0);
    if (nobody > 0) notes.push(`${inr(nobody)} on Salary Advance does not name an employee of this payroll: not recovered`);
  }
  for (const e of staff) {
    const own = await ownAdvance(companyId, e.name, date);
    if (own) await recover(e, own.ledgerId, own.openPaise, '-OWN');
  }

  // Paid before this payroll, and more than all payrolls owe: what is over is an advance, of the person it was paid to.
  const over = await balance(companyId, payableLedgerId);
  if (over > 0) {
    const extra = [...(await owedTo())].filter(([, n]) => n < 0).map(([name, n]) => ({ name, paise: -n }));
    if (extra.length && extra.reduce((n, x) => n + x.paise, 0) <= over) {
      const to = (await ledgerOf(companyId, ADVANCE, true))!;
      for (const x of extra) {
        const ref = `ADVEXC-${period}-${key(x.name)}`;
        if (await done(ref)) continue;
        await post('journal', ref, `Salary paid to ${x.name} beyond payroll ${period}: kept as advance`, to, payableLedgerId, x.paise);
        notes.push(`${inr(x.paise)} paid to ${x.name} beyond this payroll is kept as an advance`);
      }
    }
    const rest = await balance(companyId, payableLedgerId);
    if (rest > 0) notes.push(`Salary Payable is overpaid by ${inr(rest)} and the payments do not say whose it is: check them`);
  }

  if (run.payFromLedgerId) {
    const owed = Math.min(-(await balance(companyId, payableLedgerId)), staff.reduce((n, e) => n + e.netPaise, 0));
    if (owed > 0) {
      const v = await post('payment', `${PAYROLL_PAID}${period}`, `Salary paid for payroll ${period}`, payableLedgerId, run.payFromLedgerId, owed);
      notes.push(`${inr(owed)} paid (${v.voucherNumber})`);
    } else notes.push('nothing left to pay: these salaries are already paid in Books');
  }
  return notes;
}

/** The voucher by which the payroll screen already paid the salaries of one of these months ('YYYY-MM'), if any. */
export async function paidByPayroll(companyId: string, months: string[]): Promise<string | null> {
  const v = await prisma.bookkeepingVoucher.findFirst({ where: { tallyCompanyId: companyId, referenceNumber: { in: months.map((m) => `${PAYROLL_PAID}${m}`) }, status: 'active', ...alive }, select: { voucherNumber: true } });
  return v?.voucherNumber ?? null;
}
