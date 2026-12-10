/**
 * Reader for the documents that are not invoices: payment advices / receipts / screenshots, tax challans, loan papers,
 * GST returns (GSTR-1 / 3B / 2B), TDS papers and statements of account. The AI only copies what is printed (one tool
 * per kind); amounts and dates are parsed and every check is done in code. Works on a PDF / photo or on the text of
 * a spreadsheet. Firm's own key, mock-first like the other readers.
 */
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { classifyAnthropicError, costMicroUsd, ExtractorPermanentError, fileContentBlock, isPdfMime, usageOf, type MessagesClient } from './extractor';
import { invoiceDate } from './invoice-rows';
import { readMockPdfText } from './mockpdf';
import { readMockText } from './mockpng';
import { parseInrToPaise } from './money';

export type FactsKind = 'payment' | 'challan' | 'loan' | 'gst' | 'tds' | 'statement' | 'balances' | 'assets' | 'order' | 'salary';

const S = (d: string) => ({ type: 'string', description: `${d}; "" if not printed` });
const arr = (d: string, props: Record<string, unknown>) => ({ type: 'array', description: d, items: { type: 'object', properties: props } });

const SCHEMAS: Record<FactsKind, { what: string; props: Record<string, unknown> }> = {
  salary: {
    what: 'the salary sheet / payroll register / attendance sheet as a table, copied cell by cell exactly as printed or written',
    props: {
      title: S('The heading as printed, with the month it is for (e.g. "Salary for November 2026")'),
      handwritten: { type: 'boolean', description: 'true if the names or amounts are written by hand' },
      header: { type: 'array', description: 'The column headings of the table, left to right, as printed', items: { type: 'string' } },
      rows: arr('One per employee row, in order (not the total row)', { cells: { type: 'array', description: 'The cells of this row, left to right, aligned with header; "" for a blank cell', items: { type: 'string' } } }),
      unreadable: { type: 'array', description: 'Employee names whose amounts cannot be read (blurred, cut off); [] when all can be read', items: { type: 'string' } },
    },
  },
  payment: {
    what: 'every payment shown (a payment advice, receipt, voucher, UPI / NEFT / RTGS / cheque proof, or a list of payments)',
    props: {
      payments: arr('One per payment', {
        date: S('Payment date as printed'), party: S('The OTHER party: who paid the business, or whom the business paid'),
        amount: S('Amount as printed'), direction: { type: 'string', enum: ['received', 'paid', ''], description: 'received = money came IN to the business; paid = went OUT; "" if it cannot be told' },
        mode: S('UPI / NEFT / RTGS / IMPS / cheque / cash / card'), reference: S('UTR / UPI ref / cheque no / transaction id'),
        against: S('Invoice / bill number it pays, if printed'), advance: { type: 'boolean', description: 'true if it says advance' },
      }),
    },
  },
  challan: {
    what: 'every tax payment challan / receipt / acknowledgement shown',
    props: {
      challans: arr('One per challan', {
        tax: { type: 'string', enum: ['gst', 'tds', 'advance_tax', 'self_assessment_tax', 'pf', 'esi', 'professional_tax', 'other'], description: 'GST PMT-06 = gst; ITNS 281 = tds; ITNS 280 (100) = advance_tax; ITNS 280 (300) = self_assessment_tax; EPFO ECR challan = pf; ESIC challan = esi; professional tax receipt = professional_tax' },
        date: S('Payment / deposit date'), amount: S('Total amount paid'), reference: S('CIN / CPIN / BSR+serial / UTR'), period: S('Tax period / month / AY as printed'),
      }),
    },
  },
  order: {
    what: 'the purchase order or sales order: its number, date, the other party and every line exactly as printed (never an invoice: nothing is assumed billed)',
    props: {
      form: { type: 'string', enum: ['purchase_order', 'sales_order'], description: 'purchase_order when the business orders from a supplier; sales_order when a customer orders from the business' },
      order_no: S('Order number as printed'), date: S('Order date'),
      party: S('The other party (supplier for a PO, customer for an SO) — never the business itself'), party_gstin: S('That party\'s GSTIN; "" if not printed'),
      place_of_supply: S('Place of supply / delivery state if printed'),
      lines: arr('Item lines as printed', {
        description: S('Item / service description'), hsn: S('HSN / SAC'), qty: S('Quantity'), unit: S('Unit (Nos, Kg, Hrs…)'),
        rate: S('Rate per unit'), discount: S('Discount amount on the line ("" if none)'), gst_rate: S('GST rate % ("" if not printed)'), amount: S('Line amount before GST'),
      }),
      charges: arr('Other charges printed outside the lines (freight, packing, installation…); [] if none', { label: S('What the charge is'), amount: S('Amount before GST'), gst_rate: S('GST rate % ("" if not printed)') }),
      advance: S('Advance paid / received as printed ("" if none)'), total: S('Order total as printed'),
    },
  },
  assets: {
    what: 'a fixed asset register / depreciation schedule, or an asset sale (disposal) paper',
    props: {
      as_of: S('Date the register / schedule is made up to (period end)'), period_from: S('Start of the period the depreciation is for'),
      assets: arr('One per asset (or asset block) as printed; [] if none', {
        name: S('Asset or block name'), acquired: S('Date put to use / purchased'), cost: S('Original cost'),
        opening: S('Opening written-down value at the start of the period'), additions: S('Additions in the period'),
        deletions: S('Deletions / sales in the period'), rate: S('Depreciation rate %'), depreciation: S('Depreciation for the period'), closing: S('Closing written-down value'),
        block: S('Block / class the asset belongs to as printed (e.g. "Computers & Peripherals"); "" if not printed'),
        life_months: S('Useful life in MONTHS as printed (convert a life printed in years × 12); "" if not printed'),
        acc_dep: S('Accumulated depreciation up to the register date (as_of), as printed; "" if not printed'),
        status: S('Status as printed (e.g. "In use", "Sold 20/11/2026", "Scrapped"); "" if not printed'),
      }),
      method: S('Depreciation method as printed for the register: "SLM" (straight line) or "WDV" (written down value); "" if not printed'),
      method_note: S('Any printed note on how depreciation is worked out (e.g. "SLM, monthly; month of purchase counts, month of sale does not"); "" if none'),
      disposals: arr('Assets sold / scrapped (an asset sale paper or the register\'s deletions); [] if none', {
        name: S('Asset sold'), date: S('Sale date'), sale_value: S('Sale price received / receivable'), book_value: S('Written-down value on that date, if printed'), buyer: S('Buyer name'),
      }),
    },
  },
  loan: {
    what: 'the loan terms, its repayment schedule and its statement',
    props: {
      lender: S('Lender name'), account: S('Loan account number'), principal: S('Loan / sanctioned amount'), rate: S('Interest rate % per year'),
      tenure_months: S('Tenure in months'), emi: S('EMI amount'), disbursal_date: S('Disbursal date'), net_disbursed: S('Amount actually credited after deductions'),
      processing_fee: S('Processing fee (without GST)'), fee_gst: S('GST on the processing fee'), fee_gst_type: S('How that GST is printed: igst, or cgst_sgst; empty if not printed'), first_emi_date: S('First EMI date'),
      outstanding: S('Principal outstanding as printed'), outstanding_as_of: S('Date of that outstanding'),
      schedule: arr('Instalment rows as printed (EMI schedule / statement); [] if none', {
        no: S('Instalment number'), date: S('Due / paid date'), emi: S('EMI'), interest: S('Interest part'), principal: S('Principal part'), closing: S('Principal outstanding after it'),
      }),
    },
  },
  gst: {
    what: 'the GST return / statement: its form, period, invoice rows and its summary',
    props: {
      form: { type: 'string', enum: ['GSTR-1', 'GSTR-3B', 'GSTR-2B', 'GSTR-2A', 'other'], description: 'Which return / statement' },
      period: S('Tax period, e.g. "Oct 2026"'),
      invoices: arr('Invoice / note rows as printed (GSTR-1 B2B/B2C/CDNR, GSTR-2B B2B…); [] for a 3B', {
        gstin: S('Counter-party GSTIN'), party: S('Counter-party name'), invoice_no: S('Invoice / note number'), date: S('Invoice date'),
        taxable: S('Taxable value'), igst: S('IGST'), cgst: S('CGST'), sgst: S('SGST'), total: S('Invoice value'), note: { type: 'boolean', description: 'true for a credit / debit note row' },
        form: { type: 'string', enum: ['GSTR-1', 'GSTR-2B', 'GSTR-2A', ''], description: 'The return this row belongs to when the file holds more than one (e.g. a "GSTR 1" sheet and a "GSTR2B" sheet); "" when the whole file is one return' },
        itc_available: { type: 'string', enum: ['yes', 'no', ''], description: 'GSTR-2B / 2A "ITC Availability" as printed for this row; "" if not printed' },
        reverse_charge: { type: 'boolean', description: 'true when the row says the supply attracts reverse charge' },
      }),
      summary: {
        type: 'object', description: 'GSTR-3B style totals; "" where not printed',
        properties: { outward_taxable: S('3.1(a) taxable'), out_igst: S('Output IGST'), out_cgst: S('Output CGST'), out_sgst: S('Output SGST'), itc_igst: S('ITC IGST'), itc_cgst: S('ITC CGST'), itc_sgst: S('ITC SGST'), cash_paid: S('Total tax paid in cash') },
      },
    },
  },
  tds: {
    what: 'every TDS row: a certificate (Form 16A), a 26AS / TIS extract, a TDS working sheet or 26Q / 24Q data',
    props: {
      rows: arr('One per deduction', {
        deductor: S('Who deducted the tax'), deductee: S('From whose payment it was deducted'), section: S('Section as printed (194C, 194J…)'),
        date: S('Date of payment / credit'), amount: S('Amount paid / credited'), tds: S('TDS amount'), reference: S('Invoice / bill reference'),
      }),
    },
  },
  balances: {
    what: 'every ledger / party balance on the trial balance, balance sheet, opening balance list or debtors / creditors list',
    props: {
      as_of: S('The "as on" / "as at" date of the balances'),
      rows: arr('One per ledger or party with a balance; skip totals and headings', {
        ledger: S('Ledger / party name'), group: S('Its group or the heading it is under (Sundry Debtors, Capital Account, Fixed Assets…)'),
        debit: S('Debit balance (or the amount when the list is one-sided: debtors / assets)'), credit: S('Credit balance (or the amount for creditors / liabilities)'),
      }),
    },
  },
  statement: {
    what: 'the statement of account / ledger copy between the business and one party',
    props: {
      party: S('The other party (customer / supplier) — never the business itself'), as_of: S('Closing date'),
      opening: S('Opening balance amount'), closing: S('Closing balance amount'),
      closing_side: { type: 'string', enum: ['party_owes_business', 'business_owes_party', ''], description: 'Who owes whom at the close, read from the Dr/Cr and from whose books the statement is' },
      rows: arr('Rows as printed', { date: S('Date'), ref: S('Reference / particulars'), debit: S('Debit'), credit: S('Credit') }),
    },
  },
};

// ── parsed shapes ────────────────────────────────────────────────────────
const str = z.preprocess((v) => (v == null ? '' : String(v)), z.string()).catch('');
const list = <T extends z.ZodTypeAny>(t: T) => z.array(t).catch([]);
const RAW = {
  payment: z.object({ payments: list(z.object({ date: str, party: str, amount: str, direction: str, mode: str, reference: str, against: str, advance: z.boolean().catch(false) })) }),
  challan: z.object({ challans: list(z.object({ tax: str, date: str, amount: str, reference: str, period: str })) }),
  loan: z.object({
    lender: str, account: str, principal: str, rate: str, tenure_months: str, emi: str, disbursal_date: str, net_disbursed: str, processing_fee: str, fee_gst: str, fee_gst_type: str,
    first_emi_date: str, outstanding: str, outstanding_as_of: str,
    schedule: list(z.object({ no: str, date: str, emi: str, interest: str, principal: str, closing: str })),
  }),
  gst: z.object({
    form: str, period: str,
    invoices: list(z.object({ gstin: str, party: str, invoice_no: str, date: str, taxable: str, igst: str, cgst: str, sgst: str, total: str, note: z.boolean().catch(false),
      form: str, itc_available: str, reverse_charge: z.boolean().catch(false) })),
    summary: z.object({ outward_taxable: str, out_igst: str, out_cgst: str, out_sgst: str, itc_igst: str, itc_cgst: str, itc_sgst: str, cash_paid: str }).partial().catch({}),
  }),
  tds: z.object({ rows: list(z.object({ deductor: str, deductee: str, section: str, date: str, amount: str, tds: str, reference: str })) }),
  order: z.object({
    form: str, order_no: str, date: str, party: str, party_gstin: str, place_of_supply: str,
    lines: list(z.object({ description: str, hsn: str, qty: str, unit: str, rate: str, discount: str, gst_rate: str, amount: str })),
    charges: list(z.object({ label: str, amount: str, gst_rate: str })),
    advance: str, total: str,
  }),
  assets: z.object({
    as_of: str, period_from: str,
    assets: list(z.object({ name: str, acquired: str, cost: str, opening: str, additions: str, deletions: str, rate: str, depreciation: str, closing: str, block: str, life_months: str, acc_dep: str, status: str })),
    method: str, method_note: str,
    disposals: list(z.object({ name: str, date: str, sale_value: str, book_value: str, buyer: str })),
  }),
  salary: z.object({ title: str, handwritten: z.boolean().catch(false), header: list(str), rows: list(z.object({ cells: list(str) })), unreadable: list(str) }),
  balances: z.object({ as_of: str, rows: list(z.object({ ledger: str, group: str, debit: str, credit: str })) }),
  statement: z.object({ party: str, as_of: str, opening: str, closing: str, closing_side: str, rows: list(z.object({ date: str, ref: str, debit: str, credit: str })) }),
} as const;
export type FactsRaw<K extends FactsKind> = z.infer<(typeof RAW)[K]>;

/** Money as printed → paise (null when blank / unreadable). */
export const money = (v: string | null | undefined): number | null => {
  const t = (v ?? '').replace(/[₹,\s]|rs\.?|inr|\/-/gi, '').replace(/\((.*)\)/, '-$1');
  if (!t || !/\d/.test(t)) return null;
  const p = parseInrToPaise(t);
  return p == null || Number.isNaN(p) ? null : p;
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** A date as printed (dd/mm/yyyy, dd-Mon-yyyy, yyyy-mm-dd, "14 Oct 2026") → YYYY-MM-DD, or null. */
export function isoOf(v: string | null | undefined): string | null {
  const t = (v ?? '').trim();
  if (!t) return null;
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[\s-/.]([a-z]{3})[a-z]*[\s-/.,]+(\d{2,4})/i);
  if (m) {
    const mo = MONTHS.indexOf(m[2]!.toLowerCase());
    if (mo >= 0) { const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]; return `${y}-${String(mo + 1).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`; }
  }
  const d = invoiceDate(t.replace(/\s.*$/, ''));
  if (!d) return null;
  const [dd, mm, yy] = d.split('/');
  return `${yy}-${mm}-${dd}`;
}

export interface FactsResult<K extends FactsKind> { kind: K; facts: FactsRaw<K>; model: string; costMicroUsd: number }
export type FactsInput = { file: Buffer; mime: string } | { text: string; fileName: string };
export interface FactsExtractor { read<K extends FactsKind>(kind: K, input: FactsInput, client?: { name: string; gstin?: string | null } | null): Promise<FactsResult<K>> }

const SYSTEM = [
  'You copy figures from Indian business documents for an accountant. Copy values exactly as printed;',
  'never compute, total, guess or fill a value that is not printed — use "" instead. Dates as printed.',
].join(' ');

export class AnthropicFactsExtractor implements FactsExtractor {
  private client: MessagesClient;
  constructor(apiKey: string, private model: string, client?: MessagesClient) {
    this.client = client ?? new Anthropic({ apiKey, maxRetries: 3, timeout: 180_000 });
  }
  async read<K extends FactsKind>(kind: K, input: FactsInput, client?: { name: string; gstin?: string | null } | null): Promise<FactsResult<K>> {
    const spec = SCHEMAS[kind];
    const tool = { name: `record_${kind}`, description: `Record ${spec.what}. Always call this tool exactly once.`, input_schema: { type: 'object' as const, properties: spec.props } };
    const whose = client?.name ? ` These are the books of ${client.name}${client.gstin ? ` (GSTIN ${client.gstin})` : ''}.` : '';
    const ask = `Record ${spec.what} with the ${tool.name} tool.${whose}`;
    const content: Anthropic.ContentBlockParam[] = 'file' in input
      ? [fileContentBlock(input.file, input.mime), { type: 'text', text: ask }]
      : [{ type: 'text', text: `File: ${input.fileName}. Content:\n\n${input.text.slice(0, 60_000)}\n\n${ask}` }];
    let res: Anthropic.Message;
    try {
      res = await this.client.messages.create({
        model: this.model, max_tokens: 16_000, tool_choice: { type: 'auto', disable_parallel_tool_use: true }, tools: [{ ...tool, cache_control: { type: 'ephemeral' } }], output_config: { effort: 'low' },
        system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content }],
      });
    } catch (e) {
      throw classifyAnthropicError(e);
    }
    if (res.stop_reason === 'refusal') throw new ExtractorPermanentError('model refused the request');
    const call = res.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === tool.name);
    if (!call) throw new ExtractorPermanentError(`no tool call (stop_reason=${res.stop_reason})`);
    return { kind, facts: RAW[kind].parse(call.input) as FactsRaw<K>, model: res.model, costMicroUsd: costMicroUsd(res.model, usageOf(res)) };
  }
}

/** Offline reader for tests: the file carries `{ "<kind>": {…} }` (PNG tEXt / PDF metadata), or the text is that JSON. */
export class MockFactsExtractor implements FactsExtractor {
  async read<K extends FactsKind>(kind: K, input: FactsInput): Promise<FactsResult<K>> {
    const text = 'file' in input ? (isPdfMime(input.mime) ? readMockPdfText(input.file) : readMockText(input.file)) : input.text.trim().startsWith('{') ? input.text : null;
    let payload: unknown;
    try { payload = text ? (JSON.parse(text) as Record<string, unknown>)[kind] ?? {} : {}; } catch { payload = {}; }
    return { kind, facts: RAW[kind].parse(payload) as FactsRaw<K>, model: 'mock', costMicroUsd: 0 };
  }
}
