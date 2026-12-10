import Anthropic from '@anthropic-ai/sdk';
import { extractionSchema, notPaymentRaw, RECORD_UPI_TOOL, SYSTEM_PROMPT, type ExtractionInput, type ExtractionRaw } from './extraction/schema';
import { readMockText, writePngWithText } from './mockpng';
import { captionContext } from './caption';
import { readMockPdfText } from './mockpdf';

export interface ExtractorResult {
  raw: ExtractionRaw;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  latencyMs: number;
  costMicroUsd: number;
}

/**
 * What an extractor reads. `image` is the original call shape; `file` is an alias for any accepted file
 * (images or `application/pdf`). When both are given, `file` wins.
 */
export interface ExtractorInput {
  image?: Buffer;
  file?: Buffer;
  mime: string;
  /** Read before the file: the WhatsApp caption sent with it (context for what it is; never a source of values). */
  context?: { caption?: string | null } | null;
}

export interface Extractor {
  name: string;
  extract(input: ExtractorInput): Promise<ExtractorResult>;
}

/** Network / 429 / 5xx / overloaded — the worker retries these (3× exponential backoff). */
export class ExtractorTransientError extends Error {
  override name = 'ExtractorTransientError';
}
/** Bad request, refusal, unparseable output — never retried. */
export class ExtractorPermanentError extends Error {
  override name = 'ExtractorPermanentError';
}

/**
 * USD per million tokens → stored as micro-USD per MTok. Source: claude-api skill model table (2026-10).
 * Cache writes priced at 1.25× input; Haiku 5.5 cache read is not listed there — 0.1× input assumed.
 */
export const MODEL_PRICING_MICRO_USD_PER_MTOK: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-haiku-5-5': { input: 100_000, output: 500_000, cacheRead: 10_000, cacheWrite: 125_000 },
  'claude-sonnet-5-5': { input: 2_000_000, output: 10_000_000, cacheRead: 200_000, cacheWrite: 2_500_000 },
};

export function costMicroUsd(
  model: string,
  u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number },
): number {
  const p = MODEL_PRICING_MICRO_USD_PER_MTOK[model];
  if (!p) return 0;
  return Math.round(
    (u.inputTokens * p.input + u.outputTokens * p.output + u.cacheReadTokens * p.cacheRead + u.cacheWriteTokens * p.cacheWrite) /
      1_000_000,
  );
}

type ImageMime = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
const IMAGE_MIMES: ImageMime[] = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
export const PDF_MIME = 'application/pdf';

export function isPdfMime(mime: string): boolean {
  return mime.toLowerCase().split(';')[0]!.trim() === PDF_MIME;
}

/** The bytes of an extractor input (`file` alias first, then `image`). */
export function inputBytes(input: { image?: Buffer; file?: Buffer }): Buffer {
  const buf = input.file ?? input.image;
  if (!buf) throw new ExtractorPermanentError('extract() needs `file` or `image`');
  return buf;
}

/** A PDF becomes a `document` block, anything else an `image` block (unknown image types are sent as JPEG). */
export function fileContentBlock(buf: Buffer, mime: string): Anthropic.ImageBlockParam | Anthropic.DocumentBlockParam {
  if (isPdfMime(mime)) return { type: 'document', source: { type: 'base64', media_type: PDF_MIME, data: buf.toString('base64') } };
  const m = (IMAGE_MIMES as string[]).includes(mime) ? (mime as ImageMime) : 'image/jpeg';
  return { type: 'image', source: { type: 'base64', media_type: m, data: buf.toString('base64') } };
}

/** The slice of the SDK client the extractors use — tests inject a fake. */
export interface MessagesClient {
  messages: { create(params: Anthropic.MessageCreateParamsNonStreaming): PromiseLike<Anthropic.Message> };
}

/** SDK error → transient (retried by BullMQ) or permanent. */
export function classifyAnthropicError(e: unknown): ExtractorTransientError | ExtractorPermanentError {
  if (
    e instanceof Anthropic.APIConnectionError ||
    e instanceof Anthropic.RateLimitError ||
    e instanceof Anthropic.InternalServerError ||
    (e instanceof Anthropic.APIError && (e.status === 529 || e.status === 408 || e.status === 409))
  )
    return new ExtractorTransientError(e.message);
  if (e instanceof Anthropic.APIError) return new ExtractorPermanentError(`${e.status}: ${e.message}`);
  return new ExtractorTransientError(e instanceof Error ? e.message : String(e));
}

export function usageOf(res: Anthropic.Message) {
  return {
    inputTokens: res.usage.input_tokens,
    outputTokens: res.usage.output_tokens,
    cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
  };
}

export class AnthropicExtractor implements Extractor {
  readonly name: string;
  private client: MessagesClient;
  constructor(private opts: { apiKey: string; model: string; timeoutMs?: number; client?: MessagesClient }) {
    this.name = opts.model;
    // maxRetries 0: retries are owned by BullMQ so every attempt is visible and counted.
    this.client = opts.client ?? new Anthropic({ apiKey: opts.apiKey, maxRetries: 0, timeout: opts.timeoutMs ?? 60_000 });
  }

  async extract(input: ExtractorInput): Promise<ExtractorResult> {
    const block = fileContentBlock(inputBytes(input), input.mime);
    const started = Date.now();
    let res: Anthropic.Message;
    try {
      res = await this.client.messages.create({
        model: this.opts.model,
        max_tokens: 4096,
        // Current Sonnet/Opus reject forced tool_choice; `auto` + strict tool + explicit instruction instead.
        tool_choice: { type: 'auto', disable_parallel_tool_use: true },
        tools: [{ ...RECORD_UPI_TOOL, cache_control: { type: 'ephemeral' } }],
        system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        output_config: { effort: 'low' },
        messages: [
          {
            role: 'user',
            content: [
              block,
              ...(captionContext(input.context?.caption) ? [{ type: 'text' as const, text: captionContext(input.context?.caption)! }] : []),
              {
                type: 'text',
                text: 'Classify this document and record it with the record_upi_transaction tool.',
              },
            ],
          },
        ],
      });
    } catch (e) {
      throw classifyAnthropicError(e);
    }

    if (res.stop_reason === 'refusal') throw new ExtractorPermanentError('model refused the request');
    const tool = res.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === RECORD_UPI_TOOL.name,
    );
    if (!tool) throw new ExtractorPermanentError(`no tool call (stop_reason=${res.stop_reason})`);
    const parsed = extractionSchema.safeParse(tool.input);
    if (!parsed.success) throw new ExtractorPermanentError(`invalid tool input: ${parsed.error.message}`);

    const usage = usageOf(res);
    return {
      raw: parsed.data,
      model: res.model,
      ...usage,
      latencyMs: Date.now() - started,
      costMicroUsd: costMicroUsd(this.opts.model, usage),
    };
  }
}

/**
 * Deterministic offline extractor. Reads the ExtractionRaw JSON embedded by `writeMockPng` (PNG tEXt `ll-mock`
 * or JPEG COM "ll-mock:…") or by `writeMockPdf` (PDF Info /Subject or /Keywords). Files without it are classified
 * as not-a-payment (document_type 'other').
 * Set `modelName` to emulate the fallback model; `overrides` lets tests return different output per model.
 */
export class MockExtractor implements Extractor {
  readonly name: string;
  constructor(private opts: { modelName?: string; transform?: (raw: ExtractionRaw) => ExtractionRaw } = {}) {
    this.name = opts.modelName ?? 'mock';
  }
  async extract(input: ExtractorInput): Promise<ExtractorResult> {
    const started = Date.now();
    const buf = inputBytes(input);
    const text = isPdfMime(input.mime) ? readMockPdfText(buf) : readMockText(buf);
    let raw = notPaymentRaw();
    if (text) {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new ExtractorPermanentError('mock payload is not JSON');
      }
      // A payload may carry per-model variants: { default: {...}, "<model>": {...} }
      const obj = json as Record<string, unknown>;
      const variant = obj && typeof obj === 'object' && 'default' in obj ? (obj[this.name] ?? obj.default) : obj;
      const parsed = extractionSchema.safeParse(variant);
      if (!parsed.success) throw new ExtractorPermanentError(`invalid mock payload: ${parsed.error.message}`);
      raw = parsed.data;
    }
    if (this.opts.transform) raw = this.opts.transform(raw);
    return {
      raw, model: this.name, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
      latencyMs: Date.now() - started, costMicroUsd: 0,
    };
  }
}

/** PNG carrying a mock extraction payload (an ExtractionRaw, or `{ default, [model]: … }` per-model variants). */
export function writeMockPng(
  raw: ExtractionInput | { default: ExtractionInput; [model: string]: ExtractionInput },
  opts?: { width?: number; height?: number; seed?: number },
): Buffer {
  return writePngWithText(JSON.stringify(raw), opts);
}

export function createExtractor(e: { EXTRACTOR: 'anthropic' | 'mock'; ANTHROPIC_API_KEY?: string; model: string }): Extractor {
  if (e.EXTRACTOR === 'mock') return new MockExtractor({ modelName: e.model });
  if (!e.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required for the anthropic extractor');
  return new AnthropicExtractor({ apiKey: e.ANTHROPIC_API_KEY, model: e.model });
}
