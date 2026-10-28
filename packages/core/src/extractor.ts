import Anthropic from '@anthropic-ai/sdk';
import { extractionSchema, notPaymentRaw, RECORD_UPI_TOOL, SYSTEM_PROMPT, type ExtractionInput, type ExtractionRaw } from './extraction/schema';
import { readMockText, writePngWithText } from './mockpng';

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

export interface Extractor {
  name: string;
  extract(input: { image: Buffer; mime: string }): Promise<ExtractorResult>;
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

export class AnthropicExtractor implements Extractor {
  readonly name: string;
  private client: Anthropic;
  constructor(private opts: { apiKey: string; model: string; timeoutMs?: number }) {
    this.name = opts.model;
    // maxRetries 0: retries are owned by BullMQ so every attempt is visible and counted.
    this.client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 0, timeout: opts.timeoutMs ?? 60_000 });
  }

  async extract(input: { image: Buffer; mime: string }): Promise<ExtractorResult> {
    const mime = (IMAGE_MIMES as string[]).includes(input.mime) ? (input.mime as ImageMime) : 'image/jpeg';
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
              { type: 'image', source: { type: 'base64', media_type: mime, data: input.image.toString('base64') } },
              { type: 'text', text: 'Record this screenshot with the record_upi_transaction tool.' },
            ],
          },
        ],
      });
    } catch (e) {
      if (
        e instanceof Anthropic.APIConnectionError ||
        e instanceof Anthropic.RateLimitError ||
        e instanceof Anthropic.InternalServerError ||
        (e instanceof Anthropic.APIError && (e.status === 529 || e.status === 408 || e.status === 409))
      )
        throw new ExtractorTransientError(e.message);
      if (e instanceof Anthropic.APIError) throw new ExtractorPermanentError(`${e.status}: ${e.message}`);
      throw new ExtractorTransientError(e instanceof Error ? e.message : String(e));
    }

    if (res.stop_reason === 'refusal') throw new ExtractorPermanentError('model refused the request');
    const tool = res.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === RECORD_UPI_TOOL.name,
    );
    if (!tool) throw new ExtractorPermanentError(`no tool call (stop_reason=${res.stop_reason})`);
    const parsed = extractionSchema.safeParse(tool.input);
    if (!parsed.success) throw new ExtractorPermanentError(`invalid tool input: ${parsed.error.message}`);

    const usage = {
      inputTokens: res.usage.input_tokens,
      outputTokens: res.usage.output_tokens,
      cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
    };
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
 * or JPEG COM "ll-mock:…"). Images without it are classified as not-a-payment.
 * Set `modelName` to emulate the fallback model; `overrides` lets tests return different output per model.
 */
export class MockExtractor implements Extractor {
  readonly name: string;
  constructor(private opts: { modelName?: string; transform?: (raw: ExtractionRaw) => ExtractionRaw } = {}) {
    this.name = opts.modelName ?? 'mock';
  }
  async extract(input: { image: Buffer; mime: string }): Promise<ExtractorResult> {
    const started = Date.now();
    const text = readMockText(input.image);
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
