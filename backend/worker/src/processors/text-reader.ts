/** The typed-message reader (core/text-reader) bound to the firm's own key; null with no key, in mock mode or when it fails. */
import { AnthropicTextReader, sentenceOf, worthReading, type TextReader } from '@ledgerlens/core/text-reader';
import { withFirm } from '@ledgerlens/db';
import { bumpUsage, firmKeys, logger } from '@ledgerlens/server';

const readers = new Map<string, TextReader>();
let forTest: TextReader | null = null;
export const setTextReader = (r: TextReader | null) => { forTest = r; };

async function readerFor(firmId: string): Promise<TextReader | null> {
  if (forTest) return forTest;
  // Off unless asked for: every message read this way is paid for with the firm's key.
  if (process.env.TEXT_AI !== 'on' || (process.env.EXTRACTOR ?? 'mock') === 'mock') return null;
  const { anthropicKey } = await withFirm(firmId, (tx) => firmKeys(tx, firmId));
  if (!anthropicKey) return null;
  let x = readers.get(anthropicKey);
  if (!x) {
    x = new AnthropicTextReader(anthropicKey, process.env.ANTHROPIC_MODEL_FALLBACK ?? 'claude-sonnet-5-5');
    if (readers.size > 200) readers.clear();
    readers.set(anthropicKey, x);
  }
  return x;
}

export async function readTypedText(firmId: string, text: string, captureId?: string): Promise<{ say: string } | { hold: true } | null> {
  if (!worthReading(text)) return null;
  const reader = await readerFor(firmId);
  if (!reader) return null;
  try {
    const r = await reader.read(text);
    await withFirm(firmId, (tx) => bumpUsage(tx, firmId, { haiku: /sonnet/.test(r.model) ? 0 : 1, sonnet: /sonnet/.test(r.model) ? 1 : 0, costMicroUsd: r.costMicroUsd }, { captureId }));
    return sentenceOf(r.facts, text);
  } catch (e) {
    logger.warn({ firmId, err: e instanceof Error ? e.message : String(e) }, 'typed message not read by the AI: read by the rules');
    return null;
  }
}
