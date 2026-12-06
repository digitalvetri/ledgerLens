/**
 * Gate 5/7: runs the full §9 sample data through the real pipeline on a fresh firm and checks that the tally engine
 * produces exactly the planned numbers (per client, per bank, all banks; Oct, Nov, Oct–Nov), and that they equal
 * the committed seed-books.expected.json.
 */
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { closeAppDb } from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';
import { actualTally, seedBooksIntoFirm, type SeedResult } from '../scripts/seed-books-lib';

afterAll(() => closeAppDb());

describe('seed:books (§9)', () => {
  let res: SeedResult;
  let firmId: string;
  it('builds the sample data through the real pipeline', async () => {
    ({ firmId } = await makeFirm({ name: 'Sharma & Associates (test)' }));
    res = await seedBooksIntoFirm(firmId);
    console.log(res.log.join('\n'));
    expect(res.clients.map((c) => c.name)).toEqual(['Ravi Textiles', 'Kovai Traders', 'Anand Hardware']);
  }, 600_000);

  it('no-key scenario: items wait for the key, and saving a key processes them', () => {
    expect(res.awaiting.before).toEqual({ captures: 5, statements: 1 });
    expect(res.awaiting.after).toEqual({ captures: 0, statements: 0 });
  });

  it('tally numbers equal the plan for every client, bank and period', async () => {
    const actual = await actualTally(firmId, res.clients);
    const rows: string[] = [];
    for (const [client, banks] of Object.entries(res.expected))
      for (const [bank, scopes] of Object.entries(banks))
        for (const [scope, e] of Object.entries(scopes)) {
          const a = actual[client]![bank]![scope]!;
          rows.push(`${client} · ${bank} · ${scope}: lines ${a.lines}, ignored ${a.ignored}, matched ${a.matched}, missing ${a.missingProof}, not-in-bank ${a.proofNotInBank}, coverage ${(a.coverage * 100).toFixed(1)}% ${JSON.stringify(a) === JSON.stringify(e) ? '✓' : `✗ expected ${JSON.stringify(e)}`}`);
        }
    console.log(rows.join('\n'));
    expect(actual).toEqual(res.expected);
  }, 120_000);

  it('matches the committed seed-books.expected.json', () => {
    const committed = JSON.parse(readFileSync(new URL('../scripts/seed-books.expected.json', import.meta.url), 'utf8'));
    expect(res.expected).toEqual(committed);
  });
});
