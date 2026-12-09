/** The non-invoice reader (core/doc-facts) bound to the firm's own key; mock when EXTRACTOR=mock, null with no key. */
import { AnthropicFactsExtractor, MockFactsExtractor, type FactsExtractor } from '@ledgerlens/core/doc-facts';
import { withFirm } from '@ledgerlens/db';
import { firmKeys } from '@ledgerlens/server';

const readers = new Map<string, FactsExtractor>();
export async function factsFor(firmId: string): Promise<FactsExtractor | null> {
  if ((process.env.EXTRACTOR ?? 'mock') === 'mock') return new MockFactsExtractor();
  const { anthropicKey } = await withFirm(firmId, (tx) => firmKeys(tx, firmId));
  if (!anthropicKey) return null;
  let x = readers.get(anthropicKey);
  if (!x) {
    // These papers carry money (challans, EMIs, returns): read with the stronger model.
    x = new AnthropicFactsExtractor(anthropicKey, process.env.ANTHROPIC_MODEL_FALLBACK ?? 'claude-sonnet-5-5');
    if (readers.size > 200) readers.clear();
    readers.set(anthropicKey, x);
  }
  return x;
}
