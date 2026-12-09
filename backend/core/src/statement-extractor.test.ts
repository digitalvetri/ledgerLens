import { describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import PDFDocument from 'pdfkit';
import {
  AnthropicStatementExtractor, countPdfPages, createStatementExtractor, mergeStatementParts, MockStatementExtractor,
  normalizeStatementExtraction, writeMockStatementPng,
} from './statement-extractor';
import { ExtractorPermanentError, ExtractorTransientError, type MessagesClient } from './extractor';
import { RECORD_BANK_STATEMENT_TOOL, STATEMENT_SYSTEM_PROMPT, statementExtractionSchema, type StatementExtractionInput } from './extraction/statement-schema';
import { writeMockPdf } from './mockpdf';

const payload: StatementExtractionInput = {
  bank_name: 'HDFC Bank',
  account_masked: 'XXXXXXXX4321',
  period_from: '01/10/2026',
  period_to: '31/10/2026',
  opening_balance: '1,00,000.00 Cr',
  closing_balance: '96,320.00 Cr',
  lines: [
    { date: '02/10/2026', narration: 'UPI-KUMAR YARNS-kumaryarns@okicici-ICIC0001234-330198765432-INV 2231', ref: '0000330198765432', debit: '3,200.00', credit: null, balance: '96,800.00 Cr' },
    { date: '05/10/2026', narration: 'NEFT CR-RAVI TEXTILES', ref: 'N278261234', debit: null, credit: '1,500.00', balance: '98,300.00' },
    { date: '07/10/2026', narration: 'POS 4321 SRI MURUGAN HARDWARE', ref: null, debit: '1,980.00', credit: '', balance: '96,320.00' },
    { date: 'smudged', narration: 'unreadable row', ref: null, debit: '10.00', credit: null, balance: null },
    { date: '08/10/2026', narration: 'no amounts', ref: null, debit: null, credit: null, balance: null },
  ],
  issues: ['blurry'],
};

function fakeMessage(input: unknown, over: Partial<Anthropic.Message> = {}): Anthropic.Message {
  return {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'tool_use', stop_sequence: null,
    content: [{ type: 'tool_use', id: 'tu_1', name: RECORD_BANK_STATEMENT_TOOL.name, input }],
    usage: { input_tokens: 3000, output_tokens: 1500, cache_read_input_tokens: 0, cache_creation_input_tokens: 100 },
    ...over,
  } as unknown as Anthropic.Message;
}
function stub(respond: (p: Anthropic.MessageCreateParamsNonStreaming, i: number) => Anthropic.Message) {
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: MessagesClient = {
    messages: {
      create: async (p) => {
        calls.push(p);
        return respond(p, calls.length - 1);
      },
    },
  };
  return { client, calls };
}
async function pdfWithPages(n: number): Promise<Buffer> {
  const doc = new PDFDocument();
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise((r) => doc.on('end', r));
  for (let i = 1; i <= n; i++) {
    if (i > 1) doc.addPage();
    doc.text(`page ${i}`);
  }
  doc.end();
  await done;
  return Buffer.concat(chunks);
}

describe('AnthropicStatementExtractor (stubbed client)', () => {
  it('sends a PDF as a document block with the strict record_bank_statement tool', async () => {
    const { client, calls } = stub(() => fakeMessage(payload));
    const ex = new AnthropicStatementExtractor('k', 'claude-sonnet-5-5', { client });
    const pdf = await pdfWithPages(2);
    const r = await ex.extract({ file: pdf, mime: 'application/pdf' });
    expect(calls).toHaveLength(1);
    const p = calls[0]!;
    expect(p.model).toBe('claude-sonnet-5-5');
    expect(p.max_tokens).toBe(16_000);
    expect(p.tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
    expect(p.tools?.[0]).toMatchObject({ name: 'record_bank_statement', strict: true });
    expect(p.system).toEqual([{ type: 'text', text: STATEMENT_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }]);
    const content = p.messages[0]!.content as Anthropic.ContentBlockParam[];
    expect(content[0]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } });
    expect(r.raw.bank_name).toBe('HDFC Bank');
    expect(r.raw.lines).toHaveLength(5);
    expect(r.usage).toEqual({ inputTokens: 3000, outputTokens: 1500, cacheReadTokens: 0, cacheWriteTokens: 100 });
    expect(r.costMicroUsd).toBe(Math.round((3000 * 2_000_000 + 1500 * 10_000_000 + 100 * 2_500_000) / 1e6));
    expect(r.calls).toBe(1);
  });
  it('sends an image as an image block', async () => {
    const { client, calls } = stub(() => fakeMessage(payload));
    await new AnthropicStatementExtractor('k', 'm', { client }).extract({ file: Buffer.from('jpg'), mime: 'image/jpeg' });
    expect((calls[0]!.messages[0]!.content as Anthropic.ContentBlockParam[])[0]).toMatchObject({ type: 'image', source: { media_type: 'image/jpeg' } });
  });
  it('reads long PDFs in page chunks and merges the lines in order', async () => {
    const parts = [
      { ...payload, closing_balance: null, lines: [payload.lines![0]!] },
      { bank_name: null, account_masked: null, period_from: null, period_to: null, opening_balance: null, closing_balance: null, lines: [payload.lines![1]!], issues: [] },
      { bank_name: null, account_masked: null, period_from: null, period_to: null, opening_balance: null, closing_balance: '96,320.00 Cr', lines: [payload.lines![2]!], issues: ['cropped'] },
    ];
    const { client, calls } = stub((_p, i) => fakeMessage(parts[i]));
    const ex = new AnthropicStatementExtractor('k', 'claude-sonnet-5-5', { client, pagesPerChunk: 5 });
    const r = await ex.extract({ file: await pdfWithPages(12), mime: 'application/pdf' });
    expect(calls).toHaveLength(3);
    const texts = calls.map((c) => ((c.messages[0]!.content as Anthropic.ContentBlockParam[])[1] as Anthropic.TextBlockParam).text);
    expect(texts[0]).toContain('pages 1 to 5');
    expect(texts[2]).toContain('pages 11 to 12');
    expect((calls[1]!.messages[0]!.content as Anthropic.DocumentBlockParam[])[0]!.cache_control).toEqual({ type: 'ephemeral' });
    expect(r.calls).toBe(3);
    expect(r.raw.lines.map((l) => l.narration)).toEqual(payload.lines!.slice(0, 3).map((l) => l.narration));
    expect(r.raw.bank_name).toBe('HDFC Bank');
    expect(r.raw.closing_balance).toBe('96,320.00 Cr');
    expect(r.raw.issues).toEqual(['blurry', 'cropped']);
    expect(r.usage.inputTokens).toBe(9000);
  });
  it('error mapping: connection → transient; refusal / truncation / no tool → permanent', async () => {
    const run = (respond: () => Anthropic.Message) =>
      new AnthropicStatementExtractor('k', 'm', { client: stub(respond).client }).extract({ file: Buffer.from('x'), mime: 'image/png' });
    await expect(run(() => { throw new Anthropic.APIConnectionError({ message: 'down' }); })).rejects.toBeInstanceOf(ExtractorTransientError);
    await expect(run(() => fakeMessage(payload, { stop_reason: 'refusal' }))).rejects.toBeInstanceOf(ExtractorPermanentError);
    await expect(run(() => fakeMessage(payload, { stop_reason: 'max_tokens' }))).rejects.toBeInstanceOf(ExtractorPermanentError);
    await expect(run(() => fakeMessage(payload, { content: [] }))).rejects.toBeInstanceOf(ExtractorPermanentError);
  });
});

describe('countPdfPages', () => {
  it('counts pages; null for garbage', async () => {
    expect(await countPdfPages(await pdfWithPages(3))).toBe(3);
    expect(await countPdfPages(Buffer.from('nope'))).toBeNull();
  });
});

describe('MockStatementExtractor', () => {
  it('reads a payload from PNG tEXt', async () => {
    const r = await new MockStatementExtractor().extract({ file: writeMockStatementPng(payload), mime: 'image/png' });
    expect(r.raw.account_masked).toBe('XXXXXXXX4321');
    expect(r.costMicroUsd).toBe(0);
  });
  it('reads a payload from PDF metadata', async () => {
    const pdf = await writeMockPdf(payload, { title: 'HDFC statement', lines: ['02/10/2026 UPI-KUMAR YARNS 3,200.00'] });
    const r = await new MockStatementExtractor().extract({ file: pdf, mime: 'application/pdf' });
    expect(r.raw.lines).toHaveLength(5);
  });
  it('no payload → empty statement flagged not_a_statement', async () => {
    const r = await new MockStatementExtractor().extract({ file: Buffer.from('x'), mime: 'image/png' });
    expect(r.raw).toMatchObject({ lines: [], issues: ['not_a_statement'] });
  });
  it('createStatementExtractor mirrors createExtractor', () => {
    expect(createStatementExtractor({ EXTRACTOR: 'mock', model: 'claude-sonnet-5-5' })).toBeInstanceOf(MockStatementExtractor);
    expect(createStatementExtractor({ EXTRACTOR: 'anthropic', ANTHROPIC_API_KEY: 'k', model: 'm' })).toBeInstanceOf(AnthropicStatementExtractor);
    expect(() => createStatementExtractor({ EXTRACTOR: 'anthropic', model: 'm' })).toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe('normalizeStatementExtraction', () => {
  const n = normalizeStatementExtraction(statementExtractionSchema.parse(payload), 'Asia/Kolkata');
  it('header fields', () => {
    expect(n.bank).toBe('HDFC Bank');
    expect(n.accountLast4).toBe('4321');
    expect(n.periodFrom?.toISOString()).toBe('2026-09-30T18:30:00.000Z');
    expect(n.periodTo?.toISOString()).toBe('2026-10-30T18:30:00.000Z');
    expect(n.opening).toBe(10000000);
    expect(n.closing).toBe(9632000);
  });
  it('lines parsed in code with UTR from narration', () => {
    expect(n.lines).toHaveLength(3);
    expect(n.lines[0]).toMatchObject({ debitPaise: 320000, creditPaise: 0, balancePaise: 9680000, extractedUtr: '330198765432', refNo: '0000330198765432' });
    expect(n.lines[1]).toMatchObject({ debitPaise: 0, creditPaise: 150000, extractedUtr: null });
    expect(n.lines[2]!.postedAt.toISOString()).toBe('2026-10-06T18:30:00.000Z');
  });
  it('bad rows are reported, not dropped silently', () => {
    expect(n.errors).toEqual([
      { line: 4, reason: 'unparseable date "smudged"' },
      { line: 5, reason: 'row has no amount' },
    ]);
  });
  it('falls back to per-row parsing when formats are mixed; Dr balance is negative', () => {
    const m = normalizeStatementExtraction(
      statementExtractionSchema.parse({
        lines: [
          { date: '02 Oct 2026', narration: 'A', debit: '100', balance: '500.00 Dr' },
          { date: '03/10/2026', narration: 'B', credit: '(50)', balance: '-450' },
        ],
      }),
    );
    expect(m.dateFormat).toBeNull();
    expect(m.lines.map((l) => l.postedAt.toISOString())).toEqual(['2026-10-01T18:30:00.000Z', '2026-10-02T18:30:00.000Z']);
    expect(m.lines.map((l) => l.balancePaise)).toEqual([-50000, -45000]);
    expect(m.lines[1]!.creditPaise).toBe(5000);
  });
  it('mergeStatementParts of one part is identity', () => {
    const raw = statementExtractionSchema.parse(payload);
    expect(mergeStatementParts([raw])).toEqual(raw);
  });
});
