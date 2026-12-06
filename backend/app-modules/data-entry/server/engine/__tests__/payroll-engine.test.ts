import { describe, expect, it } from 'vitest'
import {
  checkRegister, classifyHeader, computePayslip, monthEnd, monthsIn, parsePayrollSheet, salaryVoucherEntries,
  type StructureLine,
} from '../payroll'

const comp = (h: string) => { const k = classifyHeader(h); return k && 'component' in k ? k.component : k && 'field' in k ? `field:${k.field}` : k ? 'unknown' : null }

describe('column headings', () => {
  it('reads the common Indian payroll headings', () => {
    expect(['Emp ID', 'Employee Name', 'Basic', 'H.R.A', 'Conveyance Allowance', 'Spl. Allowance', 'OT Amount', 'Bonus', 'Gross Salary']
      .map(comp)).toEqual(['field:code', 'field:name', 'basic', 'hra', 'conveyance', 'special', 'overtime', 'bonus', 'field:gross'])
    expect(['PF', 'EPF (12%)', 'ESI', 'Prof. Tax', 'TDS', 'Salary Advance', 'Total Deductions', 'Net Pay', 'Employer PF', 'ER ESI', 'EDLI']
      .map(comp)).toEqual(['pf', 'pf', 'esi', 'pt', 'tds', 'advance', 'field:total_deductions', 'field:net', 'employer_pf', 'employer_esi', 'employer_pf'])
  })
  it('does not confuse look-alikes', () => {
    expect(comp('Paid Leave')).toBe('field:paid_leave') // not a leaving date
    expect(comp('Date of Leaving')).toBe('field:dol')
    expect(comp('PF Wages')).toBe('field:ignore') // wage base, not a deduction
    expect(comp('PF Employer Contribution')).toBe('employer_pf') // not a total
    expect(comp('Food Deduction')).toBe('other_deduction') // not an allowance
    expect(comp('ESI No')).toBe('field:esi_number') // not the ESI amount
    expect(comp('Attendance Bonus')).toBe('bonus') // not days present
    expect(comp('Washing Allowance')).toBe('other_allowance')
    expect(comp('Uniform Kit Charges')).toBe('unknown')
  })
})

describe('payroll month', () => {
  it('reads the usual ways of writing it', () => {
    expect(monthsIn('Salary Register for the month of November 2026')).toEqual(['2026-11'])
    expect(monthsIn('Nov-26')).toEqual(['2026-11'])
    expect(monthsIn('Attendance 11/2026')).toEqual(['2026-11'])
    expect(monthsIn('payroll 2026-11.xlsx')).toEqual(['2026-11'])
    expect(monthsIn('Joined 05/11/2026')).toEqual([]) // a full date is not a payroll month
  })
  it('monthEnd', () => {
    expect(monthEnd('2026-11')).toBe('2026-11-30')
    expect(monthEnd('2028-02')).toBe('2028-02-29')
  })
})

const REGISTER = [
  ['SAKTHI FABRICS'],
  ['Salary Register for November 2026'],
  [],
  ['S.No', 'Emp Code', 'Employee Name', 'Days Present', 'Basic', 'HRA', 'Washing Allowance', 'Gross Salary', 'PF', 'ESI', 'Total Deductions', 'Net Pay', 'Employer PF'],
  ['1', 'SF001', 'Ramesh K', '28', '14,000.00', '2,800.00', '500', '17,300.00', '1,680.00', '0', '1,680.00', '15,620.00', '1,680.00'],
  ['2', 'SF002', 'Selvi M', '30', '12,000', '2,400', '0', '14,400', '1,440', '108', '1,548', '12,852', '1,440'],
  ['', '', 'TOTAL', '', '26,000', '5,200', '500', '31,700', '3,120', '108', '3,228', '28,472', '3,120'],
  [],
  ['Prepared by', '', 'Signature'],
]

describe('salary register (method A)', () => {
  it('is recognised with its month, rows and Total line; figures are kept as written', () => {
    const s = parsePayrollSheet('Sheet1', REGISTER.map((r) => r.map(String)))!
    expect(s.kind).toBe('salary_register')
    expect(s.period).toBe('2026-11')
    expect(s.rows).toHaveLength(2)
    expect(s.totals).toEqual({ gross: 3_170_000, deductions: 322_800, employer: null, net: 2_847_200 })
    const r = s.rows[0]!
    expect(r).toMatchObject({ code: 'SF001', name: 'Ramesh K', gross: 1_730_000, net: 1_562_000 })
    expect(r.amounts.map((a) => [a.key, a.paise])).toEqual([['basic', 1_400_000], ['hra', 280_000], ['other_allowance', 50_000], ['pf', 168_000], ['employer_pf', 168_000]])
    expect(s.issues).toEqual([])
    expect(checkRegister(s)).toEqual([])
  })

  it('catches a wrong net, a wrong total and a duplicate employee', () => {
    const bad = REGISTER.map((r) => r.map(String))
    bad[4]![11] = '15,000.00'
    bad[6]![7] = '31,000'
    bad.splice(6, 0, ['3', 'SF001', 'Ramesh K', '28', '1', '0', '0', '1', '0', '0', '0', '1', '0'])
    const s = parsePayrollSheet('Sheet1', bad)!
    const codes = [...s.issues, ...checkRegister(s)].map((i) => i.code)
    expect(codes).toContain('DUPLICATE_ROW')
    expect(codes).toContain('NET_MISMATCH')
    expect(codes).toContain('TOTAL_MISMATCH')
  })

  it('an unknown column is placed only when the totals prove it; otherwise it is flagged, not guessed', () => {
    const proved = parsePayrollSheet('S', [
      ['Name', 'Basic', 'Kit Charges', 'Gross', 'PF', 'Total Deductions', 'Net', 'Month'],
      ['Asha', '10000', '500', '10500', '1200', '1200', '9300', 'Nov 2026'],
    ])!
    expect(proved.rows[0]!.amounts.find((a) => a.header === 'Kit Charges')).toMatchObject({ headType: 'earning', paise: 50_000 })
    const unproved = parsePayrollSheet('S', [
      ['Name', 'Basic', 'Kit Charges', 'Net', 'Month'],
      ['Asha', '10000', '500', '9300', 'Nov 2026'],
    ])!
    expect(unproved.unknownColumns).toEqual(['Kit Charges'])
    expect(unproved.issues.find((i) => i.code === 'UNKNOWN_COLUMN')?.severity).toBe('block')
  })

  it('a plain register (gross only) books the gross as Salary; no month anywhere → blocking issue', () => {
    const s = parsePayrollSheet('Sheet1', [['Name', 'Gross', 'PF', 'Net'], ['Asha', '10000', '1200', '8800']])!
    expect(s.rows[0]!.amounts.map((a) => a.key)).toEqual(['pf', 'salary'])
    expect(s.issues.map((i) => i.code)).toEqual(['PERIOD_MISSING'])
    expect(parsePayrollSheet('Sheet1', [['Name', 'Gross', 'PF', 'Net'], ['Asha', '10000', '1200', '8800']], { fileName: 'salary_nov_2026.xlsx' })!.period).toBe('2026-11')
  })
})

describe('other sheets', () => {
  it('employee master', () => {
    const s = parsePayrollSheet('Employees', [
      ['Employee ID', 'Name', 'Date of Joining', 'Department', 'Designation', 'PAN', 'Bank A/c No', 'IFSC', 'UAN', 'ESI No'],
      ['SF001', 'Ramesh K', '01/04/2024', 'Weaving', 'Weaver', 'abcde1234f', '50100012345678', 'hdfc0001862', '100200300400', '3100123456'],
      ['SF002', 'Selvi M', '15-Jun-25', 'Packing', 'Helper', 'BAD', '', '', '', ''],
    ])!
    expect(s.kind).toBe('employee_master')
    expect(s.rows[0]!.fields).toEqual({ doj: '2024-04-01', department: 'Weaving', designation: 'Weaver', pan: 'ABCDE1234F', bank_account: '50100012345678', ifsc: 'HDFC0001862', uan: '100200300400', esi_number: '3100123456' })
    expect(s.rows[1]!.fields.doj).toBe('2025-06-15')
    expect(s.issues.map((i) => i.code)).toEqual(['PAN_FORMAT'])
  })
  it('salary structure (no month needed)', () => {
    const s = parsePayrollSheet('Structure', [['Emp Code', 'Name', 'Basic', 'HRA', 'Special Allowance', 'Effective From'], ['SF001', 'Ramesh K', '15000', '3000', '2000', '01-04-2026']])!
    expect(s.kind).toBe('salary_structure')
    expect(s.rows[0]!.effectiveFrom).toBe('2026-04-01')
    expect(s.issues).toEqual([])
  })
  it('attendance register', () => {
    const s = parsePayrollSheet('Attendance Nov-2026', [['Emp Code', 'Name', 'Working Days', 'Present', 'Paid Leave', 'LOP', 'OT Hours'], ['SF001', 'Ramesh K', '30', '27', '1', '2', '6.5']])!
    expect(s.kind).toBe('attendance')
    expect(s.period).toBe('2026-11')
    expect(s.rows[0]!.days).toMatchObject({ working: 30, present: 27, paidLeave: 1, lop: 2, overtimeHours: 6.5 })
  })
})

describe('payslip from structure × attendance (method B)', () => {
  const L = (o: Partial<StructureLine> & Pick<StructureLine, 'key' | 'headType'>): StructureLine => ({ payHeadId: o.key!, name: o.key!, calc: 'attendance', statutory: null, valuePaise: 0, percentBp: 0, ...o })
  const structure = [
    L({ key: 'basic', headType: 'earning', valuePaise: 1_500_000 }),
    L({ key: 'hra', headType: 'earning', valuePaise: 300_000 }),
    L({ key: 'pf', headType: 'deduction', statutory: 'pf', calc: 'percent_of_basic' }),
    L({ key: 'esi', headType: 'deduction', statutory: 'esi', calc: 'percent_of_gross' }),
    L({ key: 'employer_pf', headType: 'employer_contribution', statutory: 'pf', calc: 'percent_of_basic' }),
    L({ key: 'pt', headType: 'deduction', statutory: 'pt', calc: 'flat' }),
  ]
  const settings = { pf_employee_pct_bp: 1200, pf_employer_pct_bp: 1200, esi_employee_pct_bp: 75, esi_employer_pct_bp: 325, professional_tax_monthly_paise: 20_000 }
  const att = { payableDays: 30, presentDays: 27, lopDays: 2, paidLeaveDays: 1, unpaidLeaveDays: 0, overtimeMinutes: 0 }

  it('paid leave is paid; LOP cuts; PF on earned Basic; ESI on gross only within the limit; PT from settings', () => {
    const { lines, issues } = computePayslip('Ramesh', structure, att, settings)
    const by = Object.fromEntries(lines.map((l) => [l.payHeadId, l.amountPaise]))
    expect(by).toEqual({ basic: 1_400_000, hra: 280_000, pf: 168_000, esi: 12_600, employer_pf: 168_000, pt: 20_000 })
    expect(issues).toEqual([])
    // above ₹21,000 gross: no ESI
    const rich = computePayslip('Ravi', [L({ key: 'basic', headType: 'earning', valuePaise: 3_000_000 }), structure[3]!], { ...att, lopDays: 0 }, settings)
    expect(rich.lines.map((l) => l.payHeadId)).toEqual(['basic'])
  })
  it('PF wage ceiling, when set', () => {
    const r = computePayslip('Ravi', [L({ key: 'basic', headType: 'earning', valuePaise: 3_000_000 }), structure[2]!], { ...att, lopDays: 0 }, { ...settings, pf_wage_ceiling_paise: 1_500_000 })
    expect(r.lines.find((l) => l.payHeadId === 'pf')!.amountPaise).toBe(180_000)
  })
  it('never assumes: no attendance, no structure, no PF rate → blocking issues', () => {
    expect(computePayslip('A', structure, null, settings).issues[0]!.code).toBe('NO_ATTENDANCE')
    expect(computePayslip('A', [], att, settings).issues[0]!.code).toBe('NO_STRUCTURE')
    expect(computePayslip('A', structure, att, { ...settings, pf_employee_pct_bp: 0 }).issues.map((i) => i.code)).toContain('RATE_NOT_SET')
  })
  it('overtime: paid at the hourly rate; hours with no rate are flagged', () => {
    const ot = computePayslip('A', [structure[0]!, L({ key: 'overtime', headType: 'earning', calc: 'overtime_hourly', valuePaise: 10_000 })], { ...att, lopDays: 0, overtimeMinutes: 390 }, settings)
    expect(ot.lines.find((l) => l.payHeadId === 'overtime')!.amountPaise).toBe(65_000)
    expect(computePayslip('A', [structure[0]!], { ...att, overtimeMinutes: 60 }, settings).issues.map((i) => i.code)).toContain('OVERTIME_NO_RATE')
  })
})

describe('the consolidated salary voucher', () => {
  it('Dr expenses, Cr liabilities, employer share both sides, Cr Salary Payable with the net — and it balances', () => {
    const { entries, missing, net } = salaryVoucherEntries([
      { payHeadId: 'b', name: 'Basic', headType: 'earning', amountPaise: 2_600_000, ledgerId: 'SAL', payableLedgerId: null },
      { payHeadId: 'h', name: 'HRA', headType: 'earning', amountPaise: 520_000, ledgerId: 'HRA', payableLedgerId: null },
      { payHeadId: 'p', name: 'PF', headType: 'deduction', amountPaise: 312_000, ledgerId: 'PFP', payableLedgerId: null },
      { payHeadId: 'e', name: 'Employer PF', headType: 'employer_contribution', amountPaise: 312_000, ledgerId: 'ERPF', payableLedgerId: 'PFP' },
    ], 'SP')
    expect(missing).toEqual([])
    expect(net).toBe(2_808_000)
    expect(entries).toEqual([
      { ledgerId: 'SAL', entryType: 'dr', amountPaise: 2_600_000 },
      { ledgerId: 'HRA', entryType: 'dr', amountPaise: 520_000 },
      { ledgerId: 'PFP', entryType: 'cr', amountPaise: 624_000 },
      { ledgerId: 'ERPF', entryType: 'dr', amountPaise: 312_000 },
      { ledgerId: 'SP', entryType: 'cr', amountPaise: 2_808_000 },
    ])
    const dr = entries.filter((e) => e.entryType === 'dr').reduce((s, e) => s + e.amountPaise, 0)
    const cr = entries.filter((e) => e.entryType === 'cr').reduce((s, e) => s + e.amountPaise, 0)
    expect(dr).toBe(cr)
  })
  it('a head without its ledger is listed, never folded into another', () => {
    const { missing } = salaryVoucherEntries([
      { payHeadId: 'p', name: 'PF', headType: 'deduction', amountPaise: 100, ledgerId: null, payableLedgerId: null },
      { payHeadId: 'e', name: 'Employer PF', headType: 'employer_contribution', amountPaise: 100, ledgerId: 'X', payableLedgerId: null },
    ], 'SP')
    expect(missing).toHaveLength(2)
  })
})
