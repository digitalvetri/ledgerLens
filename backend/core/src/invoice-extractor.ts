/**
 * Invoice reader for the Book converter's Sales / Purchase tools: a photo, scan or PDF of GST invoices → one row per
 * invoice (both parties, numbers, taxable value, tax split, total). AI only transcribes; code parses amounts and
 * dates and checks that taxable + tax = total. Mirrors statement-extractor.ts: firm's own key, mock-first.
 */
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import {
  classifyAnthropicError, costMicroUsd, ExtractorPermanentError, fileContentBlock, isPdfMime, usageOf, type MessagesClient,
} from './extractor';
import { readMockText } from './mockpng';
import { captionContext } from './caption';
import { readMockPdfText } from './mockpdf';
import type { InvoiceRaw } from './invoice-rows';

const s = (description: string) => ({ type: 'string', description: `${description}; "" if not printed` });

const INVOICE_FIELDS = {
  seller_name: s('Seller / supplier name printed at the top of the invoice'),
  seller_gstin: s('Seller GSTIN (15 characters)'),
  buyer_name: s('Buyer name from "Bill to" / "Billed to" / "Customer"'),
  buyer_gstin: s('Buyer GSTIN (15 characters)'),
  invoice_no: s('Invoice / bill number exactly as printed'),
  invoice_date: s("Invoice date exactly as printed, e.g. '04/12/2026'"),
  hsn: s('HSN / SAC codes, comma separated'),
  description: s('Short description of what was sold, a few words'),
  taxable_value: s('Total taxable value (before GST) exactly as printed'),
  cgst: s('Total CGST amount'),
  sgst: s('Total SGST / UTGST amount'),
  igst: s('Total IGST amount'),
  cess: s('Total cess amount'),
  round_off: s('Round-off amount with its sign, e.g. -0.40'),
  total: s('Grand total / invoice value exactly as printed'),
  is_credit_or_debit_note: { type: 'boolean', description: 'true if the document is a credit note or debit note, not an invoice' },
  handwritten: { type: 'boolean', description: 'true if the items or amounts are written by hand (a bill-book page, a slip, a scribbled expense note), even on a pre-printed form; false if printed' },
  lines: {
    type: 'array',
    description: 'Each item line with its amount, as written: [{ item: "Tea", amount: "120" }]; [] when the lines show no amounts',
    items: { type: 'object', additionalProperties: false, required: ['item', 'amount'], properties: { item: { type: 'string' }, amount: { type: 'string' } } },
  },
  unreadable: {
    type: 'array',
    description: 'Fields that ARE on the document but cannot be read (blurred, cut off, smudged, covered): any of "total", "date", "invoice_no", "party", "gstin", "taxable_value", "tax". [] when everything needed is legible. Never list a field simply because the document does not have it.',
    items: { type: 'string' },
  },
  place_of_supply: s('Place of supply exactly as printed, e.g. "33-Tamil Nadu"'),
  reverse_charge: { type: 'boolean', description: 'true only if the invoice prints that GST is payable on reverse charge (Yes)' },
  discount: s('Total discount printed as its own figure (trade / cash discount), without sign'),
  other_charges: s('Total of other charges printed separately (freight, packing, delivery, loading)'),
  tax_inclusive: { type: 'boolean', description: 'true if item amounts are printed including GST (MRP / "inclusive of taxes" / thermal shop bills)' },
  total_printed: { type: 'boolean', description: 'true only if a grand total / invoice value is actually printed AND visible; false if it is missing, cut off or covered. Never add up a total yourself.' },
  original_invoice_no: s('On a credit / debit note only: the original invoice number it refers to, exactly as printed ("Against Inv No", "Ref. Invoice", "Original Invoice"); "" if not printed'),
  note_reason: s('On a credit / debit note only: what the note says it is for, word for word ("goods returned", "rate difference", "discount", "short supply", "GST correction"…); "" if it does not say'),
  payment_printed: s('Everything the document prints about how it was paid, copied word for word and joined with " | ": a Payment / Mode field, a PAID or RECEIVED stamp or note ("Received cash", "Paid by GPay"), credit terms ("Credit 30 days"), and a title that says it ("Cash Memo", "Cash Bill")'),
};

export const RECORD_INVOICES_TOOL = {
  name: 'record_invoices',
  description: 'Record every GST invoice or bill on the document exactly as printed. Always call this tool exactly once.',
  strict: true,
  input_schema: {
    type: 'object' as const,
    additionalProperties: false,
    required: ['invoices'],
    properties: {
      invoices: {
        type: 'array',
        description: 'One entry per invoice on the document; empty if the document is not an invoice',
        items: { type: 'object', additionalProperties: false, required: Object.keys(INVOICE_FIELDS), properties: INVOICE_FIELDS },
      },
    },
  },
};

const SYSTEM = [
  'You transcribe Indian GST invoices and bills for an accountant.',
  'Copy values exactly as printed. Never compute, guess or fill a value that is not printed; use "" instead.',
  'Amounts are the invoice TOTALS (not per line). If CGST and SGST are printed, copy both.',
  'A document may hold several invoices (multi-page PDF): record each one separately.',
  'Handwritten bills, slips and expense notes count too: a list of items with amounts and a total is one bill, even with no shop name, date or number.',
].join(' ');

const str = z.string();
const rawInvoice = z.object({
  seller_name: str, seller_gstin: str, buyer_name: str, buyer_gstin: str, invoice_no: str, invoice_date: str, hsn: str,
  description: str, taxable_value: str, cgst: str, sgst: str, igst: str, cess: str, round_off: str, total: str,
  is_credit_or_debit_note: z.boolean(),
  payment_printed: str.optional().default(''),
  original_invoice_no: str.optional().default(''),
  note_reason: str.optional().default(''),
  handwritten: z.boolean().optional().default(false),
  lines: z.array(z.object({ item: str, amount: str })).optional().default([]),
  unreadable: z.array(z.string()).optional().default([]),
  place_of_supply: str.optional().default(''),
  reverse_charge: z.boolean().optional().default(false),
  discount: str.optional().default(''),
  other_charges: str.optional().default(''),
  tax_inclusive: z.boolean().optional().default(false),
  total_printed: z.boolean().optional(), // not said = not confirmed (never assumed printed)
});
const rawSchema = z.object({ invoices: z.array(rawInvoice) }) satisfies z.ZodType<{ invoices: InvoiceRaw[] }>;

export interface InvoiceExtractorResult {
  invoices: InvoiceRaw[];
  model: string;
  costMicroUsd: number;
}
export interface InvoiceExtractor {
  /** `pages`: only the invoices that begin on these pages (a long file is read a few pages at a time). */
  extract(input: { file: Buffer; mime: string; caption?: string | null; pages?: string }): Promise<InvoiceExtractorResult>;
}

export class AnthropicInvoiceExtractor implements InvoiceExtractor {
  private client: MessagesClient;
  constructor(apiKey: string, private model: string, client?: MessagesClient) {
    this.client = client ?? new Anthropic({ apiKey, maxRetries: 3, timeout: 180_000 }) // interactive page, no job queue: the SDK retries dropped connections with backoff;
  }
  async extract(input: { file: Buffer; mime: string; caption?: string | null; pages?: string }): Promise<InvoiceExtractorResult> {
    let res: Anthropic.Message;
    try {
      res = await this.client.messages.create({
        model: this.model,
        max_tokens: 16_000,
        tool_choice: { type: 'auto', disable_parallel_tool_use: true },
        tools: [{ ...RECORD_INVOICES_TOOL, cache_control: { type: 'ephemeral' } }],
        system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
        output_config: { effort: 'low' },
        messages: [{ role: 'user', content: [input.pages ? { ...fileContentBlock(input.file, input.mime), cache_control: { type: 'ephemeral' as const } } : fileContentBlock(input.file, input.mime), ...(captionContext(input.caption) ? [{ type: 'text' as const, text: captionContext(input.caption)! }] : []), { type: 'text', text: input.pages ? `Record ONLY the invoices that BEGIN on page(s) ${input.pages} of this file with the record_invoices tool (an invoice that continues on the next page is still one invoice). Leave out every other page.` : 'Record the invoices with the record_invoices tool.' }] }],
      });
    } catch (e) {
      throw classifyAnthropicError(e);
    }
    if (res.stop_reason === 'refusal') throw new ExtractorPermanentError('model refused the request');
    const tool = res.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === RECORD_INVOICES_TOOL.name);
    if (!tool) throw new ExtractorPermanentError(`no tool call (stop_reason=${res.stop_reason})`);
    const parsed = rawSchema.safeParse(tool.input);
    if (!parsed.success) throw new ExtractorPermanentError(`invalid tool input: ${parsed.error.message}`);
    return { invoices: parsed.data.invoices, model: res.model, costMicroUsd: costMicroUsd(res.model, usageOf(res)) };
  }
}

/** Offline reader for tests: the PNG tEXt / PDF metadata payload is `{ "invoices": [...] }`. */
export class MockInvoiceExtractor implements InvoiceExtractor {
  async extract(input: { file: Buffer; mime: string; caption?: string | null }): Promise<InvoiceExtractorResult> {
    const text = isPdfMime(input.mime) ? readMockPdfText(input.file) : readMockText(input.file);
    const parsed = rawSchema.safeParse(text ? JSON.parse(text) : { invoices: [] });
    if (!parsed.success) throw new ExtractorPermanentError(`invalid mock payload: ${parsed.error.message}`);
    return { invoices: parsed.data.invoices, model: 'mock', costMicroUsd: 0 };
  }
}

export function createInvoiceExtractor(e: { EXTRACTOR: 'anthropic' | 'mock'; ANTHROPIC_API_KEY?: string; model: string }): InvoiceExtractor {
  if (e.EXTRACTOR === 'mock') return new MockInvoiceExtractor();
  if (!e.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required for the anthropic invoice extractor');
  return new AnthropicInvoiceExtractor(e.ANTHROPIC_API_KEY, e.model);
}

export { invoiceDate, invoiceFlags, normalizeInvoice, type InvoiceRaw, type InvoiceRow, type InvoiceSide } from './invoice-rows';
