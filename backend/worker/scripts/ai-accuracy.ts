/**
 * AI reading accuracy, per firm, from the corrections people made (no AI is called):
 *   pnpm --filter @ledgerlens/worker ai:accuracy            (every firm)
 *   pnpm --filter @ledgerlens/worker ai:accuracy -- <firmId> (one firm)
 */
import { closeAppDb } from '@ledgerlens/db';
import { aiAccuracyCheck, WINDOW_DAYS } from '../src/processors/ai-accuracy';
import { closeOpsDb } from '../src/ops/runs';

const firmId = process.argv.slice(2).find((a) => /^[0-9a-f-]{36}$/.test(a));
const out = await aiAccuracyCheck(new Date(), { firmIds: firmId ? [firmId] : undefined, email: false });
const p = (x: number) => `${(x * 100).toFixed(1)}%`;
if (!out.length) console.log(`No AI-read entries in the last ${WINDOW_DAYS} days.`);
for (const { name, level, r } of out) {
  console.log(`\n${name} — ${r.entries} AI-read entries (${r.byKind.screenshot} screenshots, ${r.byKind.bill} bills), auto-approve level ${level}`);
  for (const f of r.fields.filter((x) => x.corrected)) console.log(`  ${f.label.padEnd(20)} ${p(f.accuracy)} right (${f.corrected} corrected)`);
  console.log(`  Auto-approved: ${r.auto.n}, corrected later: ${r.auto.corrected} (${p(r.auto.rate)})`);
  for (const b of r.bands) console.log(`  Confidence ${b.from.toFixed(2)}+  ${String(b.n).padStart(5)} entries, ${p(b.rate)} corrected`);
  console.log(`  Suggested auto-approve level: ${r.suggestedThreshold ?? 'not enough data yet'}`);
}
await closeAppDb();
await closeOpsDb();
