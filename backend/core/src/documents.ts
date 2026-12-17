/**
 * Client Documents: the kinds of bookkeeping inputs a customer hands over, and the reader that sorts an uploaded file
 * into one of them. Sorting only names the file's type (and what it covers); turning it into entries is a later step.
 * Firm's own key, mock-first, like the other readers.
 */
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { classifyAnthropicError, costMicroUsd, ExtractorPermanentError, fileContentBlock, usageOf, type MessagesClient } from './extractor';

export { DOC_TYPES, DOC_TYPE_CODES, docTypeLabel, type DocType } from './document-types';
import type { DocType } from './document-types';
import { captionContext } from './caption';
import { DOC_TYPES } from './document-types';

export interface DocPart { from: number; to: number; docType: DocType }

export interface DocSortResult {
  docType: DocType;
  /** 0–1: how sure the type is */
  confidence: number;
  /** false: the content cannot be made out (blurred, blank, cut off, not a document) */
  readable: boolean;
  /** why it cannot be read, in plain words; '' when readable */
  unreadableReason: string;
  /** values on the document that cannot be read (amount under a stain, total cut off); [] when all are legible */
  unreadableParts?: string[];
  /** a PDF holding papers of different kinds: each one's pages (1-based); absent or [] when it is one document */
  parts?: DocPart[];
  /** what it covers, as printed (e.g. "Nov 2026", "01/04/2025 – 31/03/2026"); '' if not shown */
  period: string;
  /** the other party / bank / company it is about, as printed; '' if none */
  party: string;
  /** one short line describing the document */
  summary: string;
  model: string;
  costMicroUsd: number;
}

/** What the reader is given: the file itself (PDF / photo) or text pulled out of it (Excel, CSV, Word, XML). */
export type DocSortInput = {
  fileName: string;
  /** whose books these are: decides sales invoice (issued by the client) vs purchase bill (issued to it) */
  client?: { name: string; gstin?: string | null } | null;
  /** the WhatsApp caption sent with the file, read first (context only) */
  caption?: string | null;
} & ({ file: Buffer; mime: string } | { text: string });

export interface DocumentSorter {
  sort(input: DocSortInput): Promise<DocSortResult>;
}

const TYPE_LIST = DOC_TYPES.map((t) => `${t.code} = ${t.label}`).join('; ');
const SYSTEM = [
  'You sort documents an Indian business gives its accountant. Decide which ONE kind of bookkeeping input the document is,',
  `from this list: ${TYPE_LIST}.`,
  'A sales invoice is issued BY the business to a customer; a purchase bill is issued TO the business by a supplier — if',
  'you cannot tell whose invoice it is, choose the more likely one and lower the confidence. A register is a LIST of many',
  'invoices. An expense bill is for running costs (rent, fuel, food, travel, electricity, repairs); a fixed asset bill is',
  'for machinery, vehicles, computers, furniture or buildings. GSTR-1 / GSTR-3B summaries are gst_return; GSTR-2B / 2A',
  '(the ITC statement from the GST portal) is gst_2b — never a purchase register. A ledger or statement of account between',
  'the business and ONE customer or supplier (opening, invoices, payments, closing) is party_statement; a bank account',
  'statement is bank_statement. A list of outstanding balances / bills of MANY customers (or suppliers) is debtors_outstanding',
  '(creditors_outstanding). A single payment advice, receipt voucher, UPI / NEFT / RTGS screenshot, cheque or a list of',
  'payments is customer_payments (money received) or supplier_payments (money paid); advances when it is an advance.',
  'A sales / purchase ORDER (not an invoice) is sales_order / purchase_order. Loan sanction letters, loan statements, EMI',
  'schedules and EMI debit messages are loan. Rent / lease / service agreements are agreement. A list of fixed assets with',
  'cost and depreciation is asset_register; a note on selling or scrapping an asset is asset_disposal. TDS certificates',
  '(Form 16A), 26AS / TIS extracts, TDS working sheets and 26Q / 24Q data are tds; ITNS 280 / 281 and GST PMT-06 receipts',
  'and tax payment screenshots are tax_challan. Use other only when the document fits none of these.',
  'A handwritten slip or note with items and amounts is a bill even with no shop name, date or number: goods the business',
  'buys to make or sell (yarn, cloth, thread, buttons, raw material, stock) → purchase_bill; running costs (tea, food,',
  'auto, petrol, stationery, repairs) → expense_bill. A scribbled list of small spends with a total is an expense_bill.',
  'Set readable=false only when the content truly cannot be made out (blurred, blank, cut off, not a document at all) and',
  'say why in a few plain words. When the document is readable but a value that matters is on it and cannot be read',
  '(an amount under a stain, a total cut off at the edge, a blurred date), list it in unreadable_parts; never list a value',
  'the document simply does not have. Copy period and party exactly as shown. Never guess: lower the confidence instead.',
  'A PDF may hold papers of DIFFERENT kinds one after another (bills, then a bank statement, then a balance sheet). Then list',
  'every paper in parts with its first and last page, in page order, covering every page; a run of bills of the same kind is',
  'one part, but statements of two bank accounts are two. Otherwise parts is []. An invoice with its own annexure, terms or',
  'delivery note is one document, not parts. doc_type is then the kind that fills the most pages.',
].join(' ');

const TOOL = {
  name: 'record_document',
  description: 'Record what kind of bookkeeping document this is. Always call this tool exactly once.',
  strict: true,
  input_schema: {
    type: 'object' as const,
    additionalProperties: false,
    required: ['doc_type', 'confidence', 'readable', 'unreadable_reason', 'unreadable_parts', 'parts', 'period', 'party', 'summary'],
    properties: {
      doc_type: { type: 'string', enum: DOC_TYPES.map((t) => t.code), description: 'The kind of document' },
      confidence: { type: 'number', description: '0.0–1.0: how sure the doc_type is' },
      readable: { type: 'boolean', description: 'false only if the content cannot be made out' },
      unreadable_reason: { type: 'string', description: 'Why it cannot be read, a few plain words; "" if readable' },
      unreadable_parts: { type: 'array', items: { type: 'string' }, description: 'Values that ARE on the document but cannot be read: any of "total", "amount", "date", "invoice_no", "party", "gstin", "tax", "taxable_value"; [] when all are legible' },
      parts: {
        type: 'array', description: 'Only for a PDF holding papers of different kinds: each paper and its pages; else []',
        items: { type: 'object', additionalProperties: false, required: ['from_page', 'to_page', 'doc_type'], properties: { from_page: { type: 'integer' }, to_page: { type: 'integer' }, doc_type: { type: 'string', enum: DOC_TYPES.map((t) => t.code) } } },
      },
      period: { type: 'string', description: 'Date or period the document covers, as shown; "" if none' },
      party: { type: 'string', description: 'The OTHER party as shown (the customer on a sales invoice, the supplier on a purchase bill, the bank on a statement) — never the business whose books these are; "" if none' },
      summary: { type: 'string', description: 'One short line describing the document' },
    },
  },
};

const raw = z.object({
  doc_type: z.enum(DOC_TYPES.map((t) => t.code) as [string, ...string[]]).catch('other'),
  confidence: z.coerce.number().catch(0),
  readable: z.boolean().catch(true),
  unreadable_reason: z.string().catch(''),
  unreadable_parts: z.array(z.string()).catch([]),
  parts: z.array(z.object({ from_page: z.coerce.number().int(), to_page: z.coerce.number().int(), doc_type: z.enum(DOC_TYPES.map((t) => t.code) as [string, ...string[]]).catch('other') })).catch([]),
  period: z.string().catch(''),
  party: z.string().catch(''),
  summary: z.string().catch(''),
});

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…(cut)` : s);

export class AnthropicDocumentSorter implements DocumentSorter {
  private client: MessagesClient;
  constructor(apiKey: string, private model: string, client?: MessagesClient) {
    this.client = client ?? new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000 });
  }
  async sort(input: DocSortInput): Promise<DocSortResult> {
    const whose = input.client?.name
      ? ` These are the books of ${input.client.name}${input.client.gstin ? ` (GSTIN ${input.client.gstin})` : ''}: an invoice issued BY them is a sales_invoice, one issued TO them is a purchase_bill (or expense_bill / fixed_asset_bill), and a credit / debit note is sorted the same way.`
      : '';
    const said = captionContext(input.caption);
    const content: Anthropic.ContentBlockParam[] =
      'file' in input
        ? [fileContentBlock(input.file, input.mime), { type: 'text', text: `File name: ${input.fileName}.${whose}${said ? ` ${said}` : ''} Sort it with record_document.` }]
        : [{ type: 'text', text: `File name: ${input.fileName}.${whose}${said ? ` ${said}` : ''} Its content:\n\n${clip(input.text, 12_000)}\n\nSort it with record_document.` }];
    let res: Anthropic.Message;
    try {
      res = await this.client.messages.create({
        model: this.model,
        max_tokens: 3_000,
        tool_choice: { type: 'tool', name: TOOL.name },
        tools: [{ ...TOOL, cache_control: { type: 'ephemeral' } }],
        system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content }],
      });
    } catch (e) {
      throw classifyAnthropicError(e);
    }
    if (res.stop_reason === 'refusal') throw new ExtractorPermanentError('model refused the request');
    const tool = res.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === TOOL.name);
    if (!tool) throw new ExtractorPermanentError(`no tool call (stop_reason=${res.stop_reason})`);
    const r = raw.parse(tool.input);
    return {
      docType: r.doc_type as DocType,
      confidence: Math.min(1, Math.max(0, Number.isFinite(r.confidence) ? r.confidence : 0)),
      readable: r.readable,
      unreadableReason: r.unreadable_reason.trim(),
      unreadableParts: r.unreadable_parts.map((x) => x.trim().toLowerCase()).filter(Boolean),
      parts: r.parts.map((p) => ({ from: p.from_page, to: p.to_page, docType: p.doc_type as DocType })),
      period: r.period.trim(),
      party: r.party.trim(),
      summary: r.summary.trim(),
      model: res.model,
      costMicroUsd: costMicroUsd(res.model, usageOf(res)),
    };
  }
}

/**
 * Invoice-type pairs that swap when the AI's "other party" turns out to be the client itself. Credit / debit notes are
 * not here: a note keeps the name its issuer printed, and which side the client is on (read from the note) already
 * decides whether it is a sales or purchase return — flipping it as well turned a supplier's credit note into a sale return.
 */
const MIRROR: Partial<Record<DocType, DocType>> = { sales_invoice: 'purchase_bill', purchase_bill: 'sales_invoice' };

/**
 * The AI named the client itself as the other party: the document runs the other way (a "sales invoice" made out TO
 * the client is its purchase bill). Returns the corrected type, or null when nothing needs correcting.
 */
export function mirroredType(docType: DocType, party: string, clientName: string | null | undefined, sameName: (a: string, b: string) => boolean): DocType | null {
  const flip = MIRROR[docType];
  if (!flip || !party || !clientName) return null;
  return party.split(/[;,]/).some((p) => sameName(p.trim(), clientName)) ? flip : null;
}

/**
 * The pages of each paper in a mixed PDF. null: it is one document. 'unclear': it holds several, but the pages do not
 * add up (a page in none, or in two), so a person must look: no page may be lost unseen.
 */
export function mixedParts(parts: DocPart[] | undefined, pages: number): DocPart[] | 'unclear' | null {
  if (!parts || parts.length < 2 || pages < 2) return null;
  const out: DocPart[] = [];
  for (const p of [...parts].sort((a, b) => a.from - b.from)) {
    if (p.from !== (out.at(-1)?.to ?? 0) + 1 || p.to < p.from) return new Set(parts.map((x) => x.docType)).size > 1 ? 'unclear' : null;
    const last = out.at(-1);
    if (last && last.docType === p.docType && p.docType !== 'bank_statement') last.to = p.to;
    else out.push({ ...p });
  }
  if (out.at(-1)!.to !== pages) return new Set(parts.map((x) => x.docType)).size > 1 ? 'unclear' : null;
  return out.length > 1 ? out : null;
}

/** Words that name a document kind, checked against the file name and the start of its text (no AI key / tests). */
const KEYWORDS: [DocType, RegExp][] = [
  ['gst_2b', /\bgstr[\s_-]?2[ab]\b/i],
  ['gst_return', /\bgstr[\s_-]?(1|3b|9)\b/i],
  ['sales_order', /\b(sales[\s_-]?order|so[\s_-]?\d+)\b/i],
  ['purchase_order', /\b(purchase[\s_-]?order|po[\s_-]?\d+)\b/i],
  ['asset_register', /\b(asset[\s_-]?register|depreciation[\s_-]?schedule)\b/i],
  ['asset_disposal', /\b(disposal|asset[\s_-]?sale)\b/i],
  ['agreement', /\b(agreement|lease[\s_-]?deed)\b/i],
  ['party_statement', /\b(soa|statement[\s_-]?of[\s_-]?account|ledger[\s_-]?(copy|confirmation)|balance[\s_-]?confirmation)\b/i],
  ['trial_balance', /\btrial[\s_-]?balance\b/i],
  ['balance_sheet', /\bbalance[\s_-]?sheet\b/i],
  ['opening_balances', /\bopening[\s_-]?balance/i],
  ['sales_register', /\bsales[\s_-]?(register|report|summary)\b/i],
  ['purchase_register', /\bpurchase[\s_-]?(register|report|summary)\b/i],
  ['bank_statement', /\b(bank[\s_-]?(statement|stmt)|account[\s_-]?statement|passbook|stmt)\b/i],
  ['cash_book', /\bcash[\s_-]?(book|transactions?|register)\b/i],
  ['debtors_outstanding', /\b(debtors|receivables?|customer[\s_-]?outstanding)\b/i],
  ['creditors_outstanding', /\b(creditors|payables?|supplier[\s_-]?outstanding)\b/i],
  ['salary', /\b(salary|payroll|pay[\s_-]?slip|wages)\b/i],
  ['attendance', /\battendance\b/i],
  ['tax_challan', /\b(challan|pmt[\s_-]?06|itns[\s_-]?28[01]|adv(ance)?[\s_-]?tax)\b/i],
  ['tds', /\b(tds|26q|24q|26as|form[\s_-]?(16|16a|26as|24q|26q))\b/i],
  ['loan', /\b(loan|emi|sanction[\s_-]?letter)\b/i],
  ['credit_note', /\bcredit[\s_-]?note\b/i],
  ['debit_note', /\bdebit[\s_-]?note\b/i],
  ['stock', /\b(stock|inventory)\b/i],
  ['advances', /\badvance\b/i],
  ['fixed_asset_bill', /\b(fixed[\s_-]?asset|machinery|vehicle)\b/i],
  ['purchase_bill', /\b(purchase|supplier)[\s_-]?(bill|invoice)?\b/i],
  ['sales_invoice', /\b(sales?|tax)[\s_-]?invoice\b|\binvoice\b/i],
  ['expense_bill', /\b(expense|receipt|voucher)s?\b/i],
];

/** Best guess from the file name and text; confidence stays low so a person confirms it. */
export function guessDocType(fileName: string, text = ''): { docType: DocType; confidence: number } {
  const name = fileName.replace(/\.[a-z0-9]+$/i, '').replace(/[_.-]+/g, ' ');
  for (const [t, re] of KEYWORDS) if (re.test(name)) return { docType: t, confidence: 0.6 };
  const head = text.slice(0, 4_000);
  for (const [t, re] of KEYWORDS) if (re.test(head)) return { docType: t, confidence: 0.5 };
  return { docType: 'other', confidence: 0 };
}

/** Offline sorter (EXTRACTOR=mock, tests): keyword guess, always readable. */
export class MockDocumentSorter implements DocumentSorter {
  async sort(input: DocSortInput): Promise<DocSortResult> {
    const g = guessDocType(input.fileName, 'text' in input ? input.text : '');
    // Mock runs are trusted like a sure AI read, so tests can see the whole path.
    return { ...g, confidence: g.docType === 'other' ? 0.3 : 0.9, readable: true, unreadableReason: '', period: '', party: '', summary: '', model: 'mock', costMicroUsd: 0 };
  }
}
