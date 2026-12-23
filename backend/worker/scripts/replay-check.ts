/**
 * Free regression check of AI reading (no AI is called): the AI's saved answers are run through today's rules and
 * compared with what people kept.
 *   pnpm --filter @ledgerlens/worker ai:replay              (every firm)
 *   pnpm --filter @ledgerlens/worker ai:replay -- <firmId>  (one firm)
 *   add --strict to exit 1 when today's rules would auto-approve an entry people corrected.
 */
import { closeAppDb, system } from '@ledgerlens/db';
import { WINDOW_DAYS } from '../src/processors/ai-accuracy';
import { firmReplayRows, replayEntry, replaySummary, type ReplayResult } from '../src/processors/replay-check';

const args = process.argv.slice(2);
const firmId = args.find((a) => /^[0-9a-f-]{36}$/.test(a));
const strict = args.includes('--strict');
const all: ReplayResult[] = [];
const p = (x: number) => `${(x * 100).toFixed(1)}%`;
for (const id of firmId ? [firmId] : await system.listFirmIds()) {
  const rows = await firmReplayRows(id);
  all.push(...rows.map(replayEntry));
}
const s = replaySummary(all);
if (!s.entries) console.log(`No AI-read entries with saved answers in the last ${WINDOW_DAYS} days.`);
else {
  console.log(`Replayed ${s.entries} saved AI reads through today's rules (${s.unreadable} could not be read again); ${s.auto} would be auto-approved.`);
  for (const f of s.fields)
    console.log(`  ${f.label.padEnd(20)} ${p(f.agreement).padStart(6)} agree  (${f.n} entries; misread ${f.misread}, now read right ${f.fixedByRules}, changed since ${f.changedSince})`);
  console.log(`  Would auto-approve although people corrected it: ${s.danger.length}${s.danger.length ? ` — ${s.danger.slice(0, 10).join(', ')}` : ''}`);
  console.log(`  Decided differently from when it came in: ${s.drift.toAuto.length} now auto-approved, ${s.drift.toReview.length} now held for review`);
}
await closeAppDb();
if (strict && s.danger.length) process.exit(1);
