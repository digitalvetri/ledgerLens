import { describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import {
  AnthropicExtractor, ExtractorPermanentError, ExtractorTransientError, MockExtractor, writeMockPng, type MessagesClient,
} from '../extractor';
import { writeMockPdf } from '../mockpdf';
import { RECORD_UPI_TOOL, SYSTEM_PROMPT } from './schema';
import { goodRaw } from '../testutil';

const billPayload = {
  ...goodRaw({ amount: null, utr: null, txn_datetime: null, provider: 'other', txn_status: 'unknown', screenshot_perspective: 'unknown' }),
  is_payment_screenshot: false,
  document_type: 'bill' as const,
  bill: {
    merchant_name: 'Sri Murugan Hardware', merchant_gstin: null, bill_no: '2231', bill_date: '27/10/2026',
    total_amount: '1,180.00', totals_seen: ['1,000.00', '1,180.00'], pay_mode_printed: 'cash' as const, card_last4: null, upi_ref: null,
  },
};

function fakeMessage(input: unknown, over: Partial<Anthropic.Message> = {}): Anthropic.Message {
  return {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'tool_use', stop_sequence: null,
    content: [{ type: 'tool_use', id: 'tu_1', name: RECORD_UPI_TOOL.name, input }],
    usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 },
    ...over,
  } as unknown as Anthropic.Message;
}

function stub(respond: () => Anthropic.Message | Promise<Anthropic.Message>) {
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: MessagesClient = {
    messages: {
      create: async (p) => {
        calls.push(p);
        return respond();
      },
    },
  };
  return { client, calls };
}

describe('AnthropicExtractor (stubbed client)', () => {
  it('sends an image block for images, with the existing request shape', async () => {
    const { client, calls } = stub(() => fakeMessage(goodRaw()));
    const ex = new AnthropicExtractor({ apiKey: 'k', model: 'claude-haiku-5-5', client });
    const r = await ex.extract({ image: Buffer.from('img'), mime: 'image/png' });
    const p = calls[0]!;
    expect(p.model).toBe('claude-haiku-5-5');
    expect(p.max_tokens).toBe(4096);
    expect(p.tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
    expect(p.tools?.[0]).toMatchObject({ name: 'record_upi_transaction', strict: true });
    expect(p.system).toEqual([{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }]);
    const content = p.messages[0]!.content as Anthropic.ContentBlockParam[];
    expect(content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from('img').toString('base64') } });
    expect(r.raw.document_type).toBe('payment_screenshot');
    expect(r.raw.is_payment_screenshot).toBe(true);
    expect(r).toMatchObject({ inputTokens: 1000, outputTokens: 200, cacheReadTokens: 500, cacheWriteTokens: 0 });
    expect(r.costMicroUsd).toBe(Math.round((1000 * 100_000 + 200 * 500_000 + 500 * 10_000) / 1e6));
  });
  it('sends a PDF (via the `file` alias) as a document block and parses a bill', async () => {
    const { client, calls } = stub(() => fakeMessage(billPayload));
    const ex = new AnthropicExtractor({ apiKey: 'k', model: 'claude-haiku-5-5', client });
    const pdf = Buffer.from('%PDF-1.4 fake');
    const r = await ex.extract({ file: pdf, mime: 'application/pdf' });
    const content = calls[0]!.messages[0]!.content as Anthropic.ContentBlockParam[];
    expect(content[0]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } });
    expect(r.raw.document_type).toBe('bill');
    expect(r.raw.is_payment_screenshot).toBe(false);
    expect(r.raw.bill?.totals_seen).toEqual(['1,000.00', '1,180.00']);
  });
  it('unknown image mime is sent as jpeg', async () => {
    const { client, calls } = stub(() => fakeMessage(goodRaw()));
    await new AnthropicExtractor({ apiKey: 'k', model: 'm', client }).extract({ image: Buffer.from('x'), mime: 'image/heic' });
    expect((calls[0]!.messages[0]!.content as Anthropic.ImageBlockParam[])[0]!.source).toMatchObject({ media_type: 'image/jpeg' });
  });
  it('maps errors and bad outputs to the existing error classes', async () => {
    const mk = (respond: () => Anthropic.Message | Promise<Anthropic.Message>) =>
      new AnthropicExtractor({ apiKey: 'k', model: 'm', client: stub(respond).client }).extract({ image: Buffer.from('x'), mime: 'image/png' });
    await expect(mk(() => { throw new Anthropic.APIConnectionError({ message: 'down' }); })).rejects.toBeInstanceOf(ExtractorTransientError);
    await expect(mk(() => fakeMessage(goodRaw(), { stop_reason: 'refusal' }))).rejects.toBeInstanceOf(ExtractorPermanentError);
    await expect(mk(() => fakeMessage(goodRaw(), { content: [] }))).rejects.toBeInstanceOf(ExtractorPermanentError);
    await expect(mk(() => fakeMessage({ provider: 'gpay' }))).rejects.toBeInstanceOf(ExtractorPermanentError);
  });
  it('rejects a call with neither file nor image', async () => {
    const { client } = stub(() => fakeMessage(goodRaw()));
    await expect(new AnthropicExtractor({ apiKey: 'k', model: 'm', client }).extract({ mime: 'image/png' })).rejects.toBeInstanceOf(ExtractorPermanentError);
  });
});

describe('MockExtractor — bills and PDFs', () => {
  it('reads a bill payload from a PNG', async () => {
    const r = await new MockExtractor().extract({ image: writeMockPng(billPayload), mime: 'image/png' });
    expect(r.raw.document_type).toBe('bill');
    expect(r.raw.bill?.merchant_name).toBe('Sri Murugan Hardware');
  });
  it('reads a payload from PDF metadata via `file`', async () => {
    const pdf = await writeMockPdf(billPayload, { title: 'Tax Invoice', lines: ['Grand Total Rs. 1,180.00'] });
    const r = await new MockExtractor().extract({ file: pdf, mime: 'application/pdf' });
    expect(r.raw.document_type).toBe('bill');
    expect(r.raw.bill?.total_amount).toBe('1,180.00');
  });
  it('PDF without a payload → other', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
    const r = await new MockExtractor().extract({ file: pdf, mime: 'application/pdf' });
    expect(r.raw).toMatchObject({ document_type: 'other', is_payment_screenshot: false });
  });
  it('old payload without document_type stays a payment screenshot', async () => {
    const r = await new MockExtractor().extract({ image: writeMockPng(goodRaw()), mime: 'image/png' });
    expect(r.raw.document_type).toBe('payment_screenshot');
  });
});
