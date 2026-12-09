/**
 * Client Documents → Books Payroll. A salary file the client sends (employee master, salary structure, attendance
 * and / or a salary register — one sheet or many, any column names the payroll reader knows) becomes the month's
 * payroll in the client's Books company: employees, pay heads (each with its ledger), salary structures, attendance,
 * a processed payroll run and its one salary voucher (Dr salary heads / employer contributions, Cr PF / ESI / TDS
 * payable and Salary Payable).
 *
 * The month is worked out from structure + attendance with the company's payroll settings (earned = monthly × paid
 * days ÷ month days, PF on earned Basic up to the PF ceiling, ESI only up to the ESI wage limit). PF applies to an
 * employee with a UAN, ESI to one with an ESI number, unless the file itself gives those amounts. When the file also
 * has a salary register (what was actually paid), the register is what is posted, and every employee whose worked
 * figure differs is listed. Anything that blocks (no month, no structure, no attendance, deductions above gross) holds
 * the whole file with the reason; a month already posted is never changed. Safe to run again.
 */
import {
  COMPONENT_BY_KEY, SALARY_PAYABLE, computePayslip, monthEnd, monthsIn, parsePayrollSheet, rs, salaryVoucherEntries,
  type LedgerSpec, type ParsedRow, type ParsedSheet, type PayrollSettings, type StructureLine,
} from './engine/payroll';
import { prisma, alive } from './lib/prisma';
import { toNum } from './lib/money';
import { postVoucher } from './engine/posting';
import { AUTO_BOOKS_ACTOR, createCompany, findCompany, inBooks } from './autoBooks';
import { BookkeepingSettingsService } from './services/BookkeepingSettingsService';

export interface PayrollOutcome { state: 'posted' | 'held'; note: string; period?: string; employees?: number; netPaise?: number }

interface Emp {
  code: string | null; name: string; fields: ParsedRow['fields'];
  structure: Map<string, number>; month: Map<string, number>; register: Map<string, number> | null; registerNet: number | null;
  days: { working: number | null; payable: number | null; present: number | null; lop: number | null; paidLeave: number | null; unpaidLeave: number | null; overtimeHours: number | null } | null;
}

const ONE_OFF = new Set(['overtime', 'bonus', 'incentive', 'reimbursement', 'arrears', 'tds', 'pt', 'lwf', 'vpf', 'advance', 'loan', 'other_deduction']);
const hasDays = (r: ParsedRow) => Object.values(r.days).some((v) => v != null);

export async function filePayroll(
  firmId: string, clientId: string, clientName: string, sheets: { name: string; rows: string[][] }[], fileName: string,
): Promise<PayrollOutcome> {
  const held = (note: string): PayrollOutcome => ({ state: 'held', note });
  const parsed = sheets.map((s) => parsePayrollSheet(s.name, s.rows, { fileName })).filter((p): p is ParsedSheet => !!p && p.rows.length > 0);
  if (!parsed.length) return held('No employee / salary table found: the sheet needs an Employee Name column with salary, attendance or employee details');

  const titles = sheets.map((s) => [s.name, ...s.rows.slice(0, 3).map((r) => r.join(' '))].join(' ')).join(' ');
  const periods = [...new Set([...parsed.map((p) => p.period).filter((x): x is string => !!x), ...monthsIn(titles), ...monthsIn(fileName)])];
  if (!periods.length) return held('The month this payroll is for is not on the file or in its name (e.g. "Salary Nov-2026"): nothing was set');
  if (periods.length > 1) return held(`This file has more than one month (${periods.join(', ')}): send one month per file. Nothing was set`);
  const period = periods[0]!;

  // One employee across every sheet: by employee ID, else by name.
  const emps = new Map<string, Emp>();
  const keyOf = (r: ParsedRow) => (r.code ? `c:${r.code.toLowerCase()}` : `n:${r.name.toLowerCase().replace(/\s+/g, ' ')}`);
  const byName = new Map<string, string>();
  for (const p of parsed) {
    for (const r of p.rows) {
      let k = keyOf(r);
      if (!emps.has(k) && !r.code) k = byName.get(r.name.toLowerCase()) ?? k;
      const e = emps.get(k) ?? { code: r.code, name: r.name, fields: {}, structure: new Map(), month: new Map(), register: null, registerNet: null, days: null };
      emps.set(k, e); byName.set(r.name.toLowerCase(), k);
      Object.assign(e.fields, r.fields);
      // Days from several sheets (attendance, then a register's "Paid Days") fill each other in, never overwrite.
      if (hasDays(r)) {
        const d = (e.days ??= { working: null, payable: null, present: null, lop: null, paidLeave: null, unpaidLeave: null, overtimeHours: null });
        const fill = p.kind === 'salary_register' ? (k: keyof typeof d, v: number | null) => { if (d[k] == null) d[k] = v; } : (k: keyof typeof d, v: number | null) => { if (v != null) d[k] = v; };
        for (const k of Object.keys(d) as (keyof typeof d)[]) fill(k, r.days[k] ?? null);
      }
      if (p.kind === 'salary_register') {
        e.register = new Map(r.amounts.map((a) => [a.key, a.paise]));
        e.registerNet = r.net;
      } else {
        // A sheet with days is the month's attendance: its amounts (overtime, TDS…) are this month's only.
        const into = hasDays(r) ? e.month : e.structure;
        for (const a of r.amounts) (ONE_OFF.has(a.key) && hasDays(r) ? e.month : into).set(a.key, a.paise);
      }
    }
  }

  let co = await findCompany(firmId, clientId);
  if (!co) {
    await createCompany(firmId, clientId, clientName, `${period}-01`);
    co = await findCompany(firmId, clientId);
    if (!co) throw new Error('Books company was not created');
  }
  const companyId = co.id;

  return inBooks(firmId, async () => {
    // One run per company and month (a deleted one is taken back, never duplicated).
    const run0 = await prisma.bookkeepingPayrollRun.findFirst({ where: { tallyCompanyId: companyId, period } });
    if (run0?.status === 'posted' && !run0.deletedAt) return held(`Payroll for ${period} is already posted in Books: nothing was changed`);

    const settings = { pf_wage_ceiling_paise: 1_500_000, esi_wage_limit_paise: 2_100_000, ...(await BookkeepingSettingsService.get(companyId, 'payroll')) } as PayrollSettings;

    // Ledgers: the client's own ledger under any of its usual names, else created in its group.
    const groups = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, ...alive } });
    const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive } });
    const ledgerOf = async (spec: LedgerSpec) => {
      const names = [spec.name, ...(spec.also ?? [])].map((n) => n.toLowerCase());
      const have = ledgers.find((l) => names.includes(l.name.toLowerCase()));
      if (have) return have.id;
      const g = groups.find((x) => x.name.toLowerCase() === spec.group.toLowerCase());
      if (!g) throw new Error(`Books group "${spec.group}" not found`);
      const l = await prisma.bookkeepingLedger.create({ data: { tallyCompanyId: companyId, name: spec.name, groupId: g.id } });
      ledgers.push(l);
      return l.id;
    };

    // Pay heads: one per component, found by its component key or label.
    const heads = await prisma.bookkeepingPayHead.findMany({ where: { tallyCompanyId: companyId, ...alive } });
    const headOf = async (key: string) => {
      const c = COMPONENT_BY_KEY.get(key);
      if (!c) return null;
      const have = heads.find((h) => h.component === key || h.name.toLowerCase() === c.label.toLowerCase());
      if (have) return have;
      const h = await prisma.bookkeepingPayHead.create({
        data: {
          tallyCompanyId: companyId, name: c.label, headType: c.headType, calcType: c.calc, statutory: c.statutory, component: key,
          ledgerId: await ledgerOf(c.ledger), payableLedgerId: c.payable ? await ledgerOf(c.payable) : null,
        },
      });
      heads.push(h);
      return h;
    };

    const employees = await prisma.bookkeepingEmployee.findMany({ where: { tallyCompanyId: companyId, ...alive } });
    const issues: { code: string; severity: 'block' | 'warn'; message: string; employee_id?: string }[] = [];
    const lines: { employeeId: string; payHeadId: string; headType: string; amountPaise: number }[] = [];
    const diffs: string[] = [];

    for (const e of emps.values()) {
      const f = e.fields;
      let emp = employees.find((x) => (e.code && x.code === e.code) || (!e.code && x.name.toLowerCase() === e.name.toLowerCase()))
        ?? employees.find((x) => x.name.toLowerCase() === e.name.toLowerCase() && !x.code);
      const data = {
        name: e.name, code: e.code, designation: f.designation ?? emp?.designation ?? null, department: f.department ?? emp?.department ?? null,
        dateOfJoining: f.doj ?? emp?.dateOfJoining ?? null, dateOfLeaving: f.dol ?? emp?.dateOfLeaving ?? null, pan: f.pan ?? emp?.pan ?? null,
        bankAccountNumber: f.bank_account ?? emp?.bankAccountNumber ?? null, bankIfsc: f.ifsc ?? emp?.bankIfsc ?? null,
        uan: f.uan ?? emp?.uan ?? null, esiNumber: f.esi_number ?? emp?.esiNumber ?? null,
      };
      emp = emp
        ? await prisma.bookkeepingEmployee.update({ where: { id: emp.id }, data })
        : await prisma.bookkeepingEmployee.create({ data: { tallyCompanyId: companyId, ...data } });
      employees.push(emp);

      // Salary structure (monthly): from the file when it gives one; PF / ESI by the employee's UAN / ESI number.
      if (e.structure.size) {
        const keys = new Set(e.structure.keys());
        if (emp.uan && !keys.has('pf')) keys.add('pf');
        if (emp.uan && !keys.has('employer_pf')) keys.add('employer_pf');
        if (emp.esiNumber && !keys.has('esi')) keys.add('esi');
        if (emp.esiNumber && !keys.has('employer_esi')) keys.add('employer_esi');
        await prisma.bookkeepingSalaryStructureLine.deleteMany({ where: { employeeId: emp.id } });
        for (const k of keys) {
          const h = await headOf(k);
          if (h) await prisma.bookkeepingSalaryStructureLine.create({ data: { tallyCompanyId: companyId, employeeId: emp.id, payHeadId: h.id, valuePaise: e.structure.get(k) ?? 0, percentBp: 0, effectiveFrom: `${period}-01` } });
        }
      }

      // Attendance: month days, loss-of-pay days.
      const d = e.days;
      if (d) {
        const lop = d.lop ?? d.unpaidLeave ?? (d.working != null && d.payable != null ? d.working - d.payable : 0);
        const payableDays = d.working ?? (d.payable != null ? d.payable + lop : null) ?? Number(monthEnd(period).slice(8));
        const present = d.present ?? Math.max(payableDays - lop - (d.paidLeave ?? 0), 0);
        const att = { payableDays, presentDays: present, lopDays: lop, paidLeaveDays: d.paidLeave ?? 0, unpaidLeaveDays: d.unpaidLeave ?? 0, overtimeMinutes: Math.round((d.overtimeHours ?? 0) * 60) };
        await prisma.bookkeepingAttendanceRecord.upsert({
          where: { employeeId_period: { employeeId: emp.id, period } },
          create: { tallyCompanyId: companyId, employeeId: emp.id, period, ...att },
          update: att,
        });
      }

      // The month: worked out from structure + attendance (+ this month's one-off amounts).
      const sl = await prisma.bookkeepingSalaryStructureLine.findMany({ where: { employeeId: emp.id }, include: { payHead: true } });
      const structure: StructureLine[] = sl.map((s) => ({
        payHeadId: s.payHeadId, key: s.payHead.component, name: s.payHead.name, headType: s.payHead.headType as StructureLine['headType'],
        calc: s.payHead.calcType, statutory: s.payHead.statutory, valuePaise: toNum(s.valuePaise) || toNum(s.payHead.valuePaise), percentBp: s.percentBp || s.payHead.percentBp,
      }));
      for (const [k, v] of e.month) {
        const h = await headOf(k);
        if (h) structure.push({ payHeadId: h.id, key: k, name: h.name, headType: h.headType as StructureLine['headType'], calc: 'flat', statutory: h.statutory, valuePaise: v, percentBp: 0 });
      }
      const attRec = await prisma.bookkeepingAttendanceRecord.findFirst({ where: { employeeId: emp.id, period } });
      const att = attRec ? { payableDays: attRec.payableDays, presentDays: attRec.presentDays, lopDays: attRec.lopDays, paidLeaveDays: attRec.paidLeaveDays ?? 0, unpaidLeaveDays: attRec.unpaidLeaveDays ?? 0, overtimeMinutes: attRec.overtimeMinutes ?? 0 } : null;
      const worked = structure.length || !e.register ? computePayslip(e.name, structure, att, settings) : { lines: [], issues: [] };
      const workedNet = worked.lines.reduce((n, l) => n + (l.headType === 'earning' ? l.amountPaise : l.headType === 'deduction' ? -l.amountPaise : 0), 0);

      if (e.register) {
        // What was actually paid: the register is posted; a different worked figure is pointed out.
        for (const [k, v] of e.register) {
          const h = await headOf(k);
          if (h && v) lines.push({ employeeId: emp.id, payHeadId: h.id, headType: h.headType, amountPaise: v });
        }
        const regNet = e.registerNet ?? [...e.register].reduce((n, [k, v]) => n + (COMPONENT_BY_KEY.get(k)?.headType === 'earning' ? v : COMPONENT_BY_KEY.get(k)?.headType === 'deduction' ? -v : 0), 0);
        if (worked.lines.length && Math.abs(regNet - workedNet) >= 100) diffs.push(`${e.name}: register net ${rs(regNet)}, worked ${rs(workedNet)}`);
      } else {
        for (const i of worked.issues) issues.push({ ...i, employee_id: emp.id });
        for (const l of worked.lines) lines.push({ employeeId: emp.id, payHeadId: l.payHeadId, headType: l.headType, amountPaise: l.amountPaise });
      }
    }

    const blocks = issues.filter((i) => i.severity === 'block');
    if (blocks.length) return held(`Payroll for ${period} was not processed: ${blocks.slice(0, 5).map((b) => b.message).join(' · ')}`);
    if (!lines.length) return held('No salary amounts found for this month: nothing was set');

    const sum = (t: string) => lines.filter((l) => l.headType === t).reduce((n, l) => n + l.amountPaise, 0);
    const gross = sum('earning'), ded = sum('deduction'), employer = sum('employer_contribution'), net = gross - ded;
    const salaryPayableLedgerId = await ledgerOf(SALARY_PAYABLE);

    // One voucher for the month.
    const totals = new Map<string, { payHeadId: string; name: string; headType: 'earning' | 'deduction' | 'employer_contribution'; amountPaise: number; ledgerId: string | null; payableLedgerId: string | null }>();
    for (const l of lines) {
      const h = heads.find((x) => x.id === l.payHeadId)!;
      const t = totals.get(h.id) ?? { payHeadId: h.id, name: h.name, headType: h.headType as 'earning', amountPaise: 0, ledgerId: h.ledgerId, payableLedgerId: h.payableLedgerId };
      t.amountPaise += l.amountPaise;
      totals.set(h.id, t);
    }
    const v = salaryVoucherEntries([...totals.values()], salaryPayableLedgerId);
    if (v.missing.length) return held(`Payroll for ${period}: ${v.missing.join('; ')}`);

    const run = await prisma.$transaction(async (tx) => {
      const data = {
        status: 'processed', method: 'import', grossPaise: gross, deductionsPaise: ded, employerPaise: employer, netPaise: net,
        employeeCount: new Set(lines.map((l) => l.employeeId)).size, salaryPayableLedgerId, issues, processedByUserId: AUTO_BOOKS_ACTOR, deletedAt: null, voucherId: null,
      };
      const r = run0 ? await tx.bookkeepingPayrollRun.update({ where: { id: run0.id }, data }) : await tx.bookkeepingPayrollRun.create({ data: { tallyCompanyId: companyId, period, ...data } });
      await tx.bookkeepingPayrollLine.deleteMany({ where: { payrollRunId: r.id } });
      for (const l of lines) await tx.bookkeepingPayrollLine.create({ data: { tallyCompanyId: companyId, payrollRunId: r.id, ...l } });
      return r;
    });
    const posted = await postVoucher(companyId, { voucherTypeCode: 'payroll', date: monthEnd(period), narration: `Payroll for ${period} · from ${fileName}`, entries: v.entries }, AUTO_BOOKS_ACTOR);
    await prisma.bookkeepingPayrollRun.update({ where: { id: run.id }, data: { status: 'posted', voucherId: posted.id } });

    const note = [
      `Payroll for ${period} posted in Books: ${run.employeeCount} employee(s), gross ${rs(gross)}, deductions ${rs(ded)}, employer contributions ${rs(employer)}, net pay ${rs(net)} to Salary Payable`,
      diffs.length ? `register differs from the worked salary — ${diffs.slice(0, 5).join('; ')}` : '',
      issues.length ? issues.slice(0, 3).map((i) => i.message).join(' · ') : '',
    ].filter(Boolean).join(' · ');
    return { state: 'posted', note, period, employees: run.employeeCount, netPaise: net };
  });
}

