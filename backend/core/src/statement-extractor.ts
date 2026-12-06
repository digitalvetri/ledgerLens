/**
 * §6.4 StatementExtractor — AI reading of bank statements that are images or scanned PDFs (no text layer).
 * Mirrors extractor.ts: same BYOK client setup, error classes, usage + cost accounting; mock-first.
 */
import Anthropic from '@anthropic-ai/sdk';
import {
  classifyAnthropicError, costMicroUsd, ExtractorPermanentError, fileContentBlock, isPdfMime, usageOf,
  type MessagesClient,
} from './extractor';
import {
  RECORD_BANK_STATEMENT_TOOL, STATEMENT_SYSTEM_PROMPT, statementExtractionSchema, type StatementExtractionInput,
  type StatementExtractionRaw,
} from './extraction/statement-schema';
import { readMockText, writePngWithText } from './mockpng';
import { readMockPdfText } from './mockpdf';
import { parseAmountCell, type StatementLine } from './statement';
import { detectDateFormat, parseStatementDate, parseUpiDate, DEFAULT_TZ } from './dates';
import { parseInrToPaise } from './money';
import { extractUtrFromNarration, isValidUtr, normalizeUtr } from './utr';

export interface StatementUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface StatementExtractorResult {
  raw: StatementExtractionRaw;
  model: string;
  usage: StatementUsage;
  costMicroUsd: number;
  latencyMs: number;
  /** number of model calls made (> 1 when a long PDF was read in page chunks) */
  calls: number;
}

export interface StatementExtractor {
  name: string;
  extract(input: { file: Buffer; mime: string }): Promise<StatementExtractorResult>;
}

/** Page count of a PDF via pdfjs-dist, or null when it cannot be read (encrypted, corrupt). */
export async function countPdfPages(buf: Buffer): Promise<number | null> {
  try {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({
      data: new Uint8Array(buf), disableFontFace: true, useSystemFonts: false, verbosity: 0,
    });
    try {
      const pdf = await task.promise;
      return pdf.numPages;
    } finally {
      await task.destroy();
    }
  } catch {
    return null;
  }
}

const DEFAULT_PAGES_PER_CHUNK = 10;

/**
 * Real extractor. A PDF goes as a `document` block, an image as an `image` block. PDFs longer than `pagesPerChunk`
 * (default 10, §6.4) are read in page ranges: the same document block (prompt-cached) is sent once per range with an
 * instruction to record only those pages, and the lines are concatenated in order. Page counting uses pdfjs-dist;
 * if the count is unavailable the PDF is read in one call.
 */
export class AnthropicStatementExtractor implements StatementExtractor {
  readonly name: string;
  private client: MessagesClient;
  private pagesPerChunk: number;
  constructor(
    apiKey: string,
    private model: string,
    private opts: { timeoutMs?: number; maxTokens?: number; pagesPerChunk?: number; client?: MessagesClient } = {},
  ) {
    this.name = model;
    this.pagesPerChunk = Math.max(1, opts.pagesPerChunk ?? DEFAULT_PAGES_PER_CHUNK);
    // maxRetries 0: retries are owned by BullMQ so every attempt is visible and counted.
    this.client = opts.client ?? new Anthropic({ apiKey, maxRetries: 0, timeout: opts.timeoutMs ?? 300_000 });
  }

  private async call(block: Anthropic.ImageBlockParam | Anthropic.DocumentBlockParam, instruction: string) {
    let res: Anthropic.Message;
    try {
      res = await this.client.messages.create({
        model: this.model,
        max_tokens: this.opts.maxTokens ?? 16_000,
        // Same as extractor.ts: current Sonnet/Opus reject forced tool_choice; `auto` + strict tool + explicit instruction.
        tool_choice: { type: 'auto', disable_parallel_tool_use: true },
        tools: [{ ...RECORD_BANK_STATEMENT_TOOL, cache_control: { type: 'ephemeral' } }],
        system: [{ type: 'text', text: STATEMENT_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        output_config: { effort: 'low' },
        messages: [{ role: 'user', content: [block, { type: 'text', text: instruction }] }],
      });
    } catch (e) {
      throw classifyAnthropicError(e);
    }
    if (res.stop_reason === 'refusal') throw new ExtractorPermanentError('model refused the request');
    if (res.stop_reason === 'max_tokens') throw new ExtractorPermanentError('statement output truncated (max_tokens)');
    const tool = res.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === RECORD_BANK_STATEMENT_TOOL.name,
    );
    if (!tool) throw new ExtractorPermanentError(`no tool call (stop_reason=${res.stop_reason})`);
    const parsed = statementExtractionSchema.safeParse(tool.input);
    if (!parsed.success) throw new ExtractorPermanentError(`invalid tool input: ${parsed.error.message}`);
    return { raw: parsed.data, res };
  }

  async extract(input: { file: Buffer; mime: string }): Promise<StatementExtractorResult> {
    const started = Date.now();
    const pdf = isPdfMime(input.mime);
    const block = fileContentBlock(input.file, input.mime);
    const pages = pdf ? await countPdfPages(input.file) : null;
    const ranges: [number, number][] = [];
    if (pages && pages > this.pagesPerChunk)
      for (let p = 1; p <= pages; p += this.pagesPerChunk) ranges.push([p, Math.min(pages, p + this.pagesPerChunk - 1)]);

    const usage: StatementUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    let model = this.model;
    const add = (res: Anthropic.Message) => {
      const u = usageOf(res);
      usage.inputTokens += u.inputTokens;
      usage.outputTokens += u.outputTokens;
      usage.cacheReadTokens += u.cacheReadTokens;
      usage.cacheWriteTokens += u.cacheWriteTokens;
      model = res.model;
    };

    let raw: StatementExtractionRaw;
    if (!ranges.length) {
      const r = await this.call(block, 'Record this bank statement with the record_bank_statement tool.');
      add(r.res);
      raw = r.raw;
    } else {
      // Cache the (large) document block so every chunk after the first reads it from the prompt cache.
      const cached = { ...block, cache_control: { type: 'ephemeral' as const } };
      const parts: StatementExtractionRaw[] = [];
      for (const [from, to] of ranges) {
        const r = await this.call(
          cached,
          `This statement has ${pages} pages. Record ONLY the transaction lines printed on pages ${from} to ${to} ` +
            'with the record_bank_statement tool, plus the header fields if they are visible on those pages (else null).',
        );
        add(r.res);
        parts.push(r.raw);
      }
      raw = mergeStatementParts(parts);
    }
    return {
      raw, model, usage, costMicroUsd: costMicroUsd(this.model, usage), latencyMs: Date.now() - started, calls: Math.max(1, ranges.length),
    };
  }
}

/** Chunked reads → one statement: header fields from the first chunk that has them (closing from the last). */
export function mergeStatementParts(parts: StatementExtractionRaw[]): StatementExtractionRaw {
  const first = <K extends keyof StatementExtractionRaw>(k: K) => parts.find((p) => p[k] != null)?.[k] ?? null;
  return statementExtractionSchema.parse({
    bank_name: first('bank_name'),
    account_masked: first('account_masked'),
    period_from: first('period_from'),
    period_to: first('period_to'),
    opening_balance: first('opening_balance'),
    closing_balance: [...parts].reverse().find((p) => p.closing_balance != null)?.closing_balance ?? null,
    lines: parts.flatMap((p) => p.lines),
    issues: [...new Set(parts.flatMap((p) => p.issues))],
  });
}

/**
 * Deterministic offline statement extractor. Reads a StatementExtractionRaw JSON from a PNG tEXt `ll-mock` chunk /
 * JPEG COM (mockpng) or from PDF Info /Subject or /Keywords (mockpdf). A payload may carry per-model variants
 * `{ default, [model]: … }`. Files without a payload yield an empty statement with issue `not_a_statement`.
 */
export class MockStatementExtractor implements StatementExtractor {
  readonly name: string;
  constructor(private opts: { modelName?: string } = {}) {
    this.name = opts.modelName ?? 'mock';
  }
  async extract(input: { file: Buffer; mime: string }): Promise<StatementExtractorResult> {
    const started = Date.now();
    const text = isPdfMime(input.mime) ? readMockPdfText(input.file) : readMockText(input.file);
    let json: unknown = { lines: [], issues: ['not_a_statement'] };
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        throw new ExtractorPermanentError('mock payload is not JSON');
      }
      const obj = json as Record<string, unknown>;
      if (obj && typeof obj === 'object' && 'default' in obj) json = obj[this.name] ?? obj.default;
    }
    const parsed = statementExtractionSchema.safeParse(json);
    if (!parsed.success) throw new ExtractorPermanentError(`invalid mock payload: ${parsed.error.message}`);
    return {
      raw: parsed.data, model: this.name, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costMicroUsd: 0, latencyMs: Date.now() - started, calls: 1,
    };
  }
}

/** PNG carrying a mock statement payload (tests / seed). For a PDF use `writeMockPdf(payload)`. */
export function writeMockStatementPng(raw: StatementExtractionInput, opts?: { width?: number; height?: number; seed?: number }): Buffer {
  return writePngWithText(JSON.stringify(raw), opts);
}

export function createStatementExtractor(e: { EXTRACTOR: 'anthropic' | 'mock'; ANTHROPIC_API_KEY?: string; model: string }): StatementExtractor {
  if (e.EXTRACTOR === 'mock') return new MockStatementExtractor({ modelName: e.model });
  if (!e.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required for the anthropic statement extractor');
  return new AnthropicStatementExtractor(e.ANTHROPIC_API_KEY, e.model);
}

export interface NormalizedStatement {
  bank: string | null;
  accountLast4: string | null;
  periodFrom: Date | null;
  periodTo: Date | null;
  /** paise; negative for an overdrawn (Dr) balance */
  opening: number | null;
  closing: number | null;
  lines: StatementLine[];
  /** rows that could not be turned into a line (1-based index into raw.lines) */
  errors: { line: number; reason: string }[];
  /** the date format detected across line dates, or null when per-row fallback parsing was used */
  dateFormat: string | null;
}

function balanceToPaise(v: string | null): number | null {
  if (v == null) return null;
  const a = parseAmountCell(v);
  if (a) return a.negative || a.drcr === 'dr' ? -a.paise : a.paise;
  return parseInrToPaise(v);
}

function amountToPaise(v: string | null): number | null {
  if (v == null) return 0;
  const a = parseAmountCell(v);
  if (a) return a.paise;
  const p = parseInrToPaise(v);
  return p == null ? null : Math.abs(p);
}

/**
 * Model strings → typed statement (parsing in code: money.ts / statement.parseAmountCell, dates.ts
 * detectDateFormat + parseStatementDate with a parseUpiDate fallback, utr.extractUtrFromNarration).
 * The running-balance check is the caller's (§6.1 step 3).
 */
export function normalizeStatementExtraction(raw: StatementExtractionRaw, tz = DEFAULT_TZ): NormalizedStatement {
  const lineDates = raw.lines.map((l) => l.date ?? '').filter(Boolean);
  const fmt = detectDateFormat(lineDates);
  const parseDate = (v: string | null): Date | null => {
    if (!v) return null;
    const own = fmt ? null : detectDateFormat([v]);
    return (fmt && parseStatementDate(v, fmt, tz)) || (own && parseStatementDate(v, own, tz)) || parseUpiDate(v, tz);
  };

  const lines: StatementLine[] = [];
  const errors: { line: number; reason: string }[] = [];
  raw.lines.forEach((l, i) => {
    const n = i + 1;
    const postedAt = parseDate(l.date);
    if (!postedAt) {
      errors.push({ line: n, reason: l.date ? `unparseable date "${l.date}"` : 'no date' });
      return;
    }
    const debit = amountToPaise(l.debit);
    const credit = amountToPaise(l.credit);
    if (debit == null || credit == null) {
      errors.push({ line: n, reason: 'unparseable debit/credit amount' });
      return;
    }
    if (debit === 0 && credit === 0) {
      errors.push({ line: n, reason: 'row has no amount' });
      return;
    }
    const narration = l.narration ?? '';
    const refUtr = normalizeUtr(l.ref);
    lines.push({
      postedAt,
      narration,
      refNo: l.ref,
      extractedUtr: extractUtrFromNarration(narration) ?? (refUtr && isValidUtr(refUtr) && /\bUPI\b/i.test(narration) ? refUtr : null),
      debitPaise: debit,
      creditPaise: credit,
      balancePaise: balanceToPaise(l.balance),
    });
  });

  const acctDigits = (raw.account_masked ?? '').replace(/\D/g, '');
  return {
    bank: raw.bank_name,
    accountLast4: acctDigits.length >= 4 ? acctDigits.slice(-4) : null,
    periodFrom: parseDate(raw.period_from),
    periodTo: parseDate(raw.period_to),
    opening: balanceToPaise(raw.opening_balance),
    closing: balanceToPaise(raw.closing_balance),
    lines,
    errors,
    dateFormat: fmt,
  };
}
