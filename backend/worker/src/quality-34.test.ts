/**
 * Quality round 34 (real Postgres + RLS and Redis): every WhatsApp file ends somewhere with a reason, never stuck.
 * - empty / damaged / too-large files fail at once with a plain reason (no retries that cannot help);
 * - the pipeline watch marks captures stuck for 24 hours failed and reports stuck work, long queues and failure spikes;
 * - per-queue jobs at a time can be set from the environment.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { writeMockPng } from '@ledgerlens/core';
import { goodRaw } from '@ledgerlens/core/testutil';
import { captures, closeAppDb, eq, sql, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { ingestMedia, isReadableImage } from './processors/ingest';
import { FAILED_ALERT_COUNT, stuckCounts, STUCK_FAIL_MS, WAIT_ALERT_MS, watchProblems, type QueueState } from './processors/watch';
import { parseConcurrency } from './concurrency';
import { accuracyAlertLines, accuracyReport, firmReadEntries } from './processors/ai-accuracy';

let firmId = '';
let g: Awaited<ReturnType<typeof makeGroup>>;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  g = await makeGroup(firmId, { clientName: 'Quality Test Traders' });
});
afterAll(() => closeAppDb());

async function newCapture(over: Partial<typeof captures.$inferInsert> = {}) {
  const [c] = await withFirm(firmId, (tx) =>
    tx.insert(captures).values({
      firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `Q${randomUUID().slice(0, 12)}`, senderName: 'Owner',
      messageTs: new Date(), rawMessage: { key: { id: 'x' } }, status: 'received', caption: null, kind: 'image', mime: 'image/png', ...over,
    }).returning(),
  );
  return c!;
}
const send = async (file: Buffer, mime = 'image/png') => {
  const c = await newCapture({ mime });
  const out = await ingestMedia(firmId, c.id, { download: async () => ({ base64: file.toString('base64'), mimetype: mime }) });
  const [row] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, c.id)));
  return { out, row: row! };
};

describe('files that can never be read fail at once, with the reason', () => {
  it('an empty file', async () => {
    const { out, row } = await send(Buffer.alloc(0));
    expect(out).toEqual({ failed: 'empty' });
    expect(row.status).toBe('failed');
    expect(row.error).toMatch(/empty/);
  });
  it('a damaged photo (cut off half way)', async () => {
    const png = await writeMockPng(goodRaw({ amount: '500' }), { seed: 1 });
    const { out, row } = await send(png.subarray(0, Math.floor(png.length / 3)));
    expect(out).toEqual({ failed: 'unreadable' });
    expect(row.error).toMatch(/could not be opened/);
  });
  it('text pretending to be a photo', async () => {
    const { out } = await send(Buffer.from('this is not a picture at all'), 'image/jpeg');
    expect(out).toEqual({ failed: 'unreadable' });
  });
  it('a file over the size limit', async () => {
    const { out, row } = await send(Buffer.alloc(11 * 1024 * 1024, 1));
    expect(out).toEqual({ failed: 'too_large' });
    expect(row.error).toMatch(/larger than 10 MB/);
  });
  it('a good photo still goes on to be read', async () => {
    const png = await writeMockPng(goodRaw({ amount: '750' }), { seed: 2 });
    expect(await isReadableImage(png)).toBe(true);
    const { row } = await send(png);
    expect(row.status).toBe('queued');
  });
});

describe('pipeline watch', () => {
  it('a capture stuck for over 24 hours is marked failed; a recent one is left alone', async () => {
    const old = await newCapture({ status: 'processing' });
    const fresh = await newCapture({ status: 'processing' });
    await withFirm(firmId, (tx) => tx.execute(sql`update captures set updated_at = now() - interval '25 hours' where id = ${old.id}`));
    const counts = await stuckCounts(new Date(), [firmId]); // only this test's firm: never other data in the database
    expect(counts.capturesFailed).toBe(1);
    const rows = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.firmId, firmId)));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(old.id)!.status).toBe('failed');
    expect(byId.get(old.id)!.error).toMatch(/Read again/);
    expect(byId.get(fresh.id)!.status).toBe('processing');
    expect(STUCK_FAIL_MS).toBe(24 * 3_600_000);
  });

  const q = (over: Partial<QueueState>): QueueState => ({ name: 'extract', waiting: 0, oldestWaitMs: 0, failedLastHour: 0, ...over });
  const none = { captures: 0, documents: 0, statements: 0, capturesFailed: 0 };

  it('all quiet → no problems', () => {
    expect(watchProblems(none, [q({}), q({ name: 'ingest-media', waiting: 3, oldestWaitMs: 60_000 })])).toEqual([]);
  });
  it('stuck work, a queue behind and a failure spike are each reported', () => {
    const p = watchProblems({ captures: 2, documents: 1, statements: 1, capturesFailed: 3 }, [
      q({ waiting: 40, oldestWaitMs: WAIT_ALERT_MS + 1 }),
      q({ name: 'document-sort', failedLastHour: FAILED_ALERT_COUNT }),
    ]);
    expect(p.map((x) => x.code)).toEqual(['stuck-captures', 'stuck-documents', 'stuck-statements', 'stuck-failed', 'queue-behind:extract', 'queue-failing:document-sort']);
  });
  it('scheduled queues wait by design and are not reported as behind', () => {
    expect(watchProblems(none, [q({ name: 'db-ops', waiting: 1, oldestWaitMs: 10 * WAIT_ALERT_MS })])).toEqual([]);
  });
});

describe('jobs at a time from the environment', () => {
  it('reads known queues and sane numbers only', () => {
    const m = parseConcurrency('extract=12, document-sort = 8, nope=3, ingest-media=0, email=abc, parse-text=100');
    expect([...m]).toEqual([['extract', 12], ['document-sort', 8]]);
    expect(parseConcurrency(undefined).size).toBe(0);
  });
});

describe('AI accuracy from people\'s corrections', () => {
  const e = (confidence: number, auto: boolean, corrected: string[] = [], kind: 'bill' | 'screenshot' = 'screenshot') => ({ kind, confidence, auto, corrected });

  it('field accuracy, auto-approved corrected share and confidence bands', () => {
    const rows = [
      ...Array.from({ length: 40 }, () => e(0.97, true)),
      e(0.96, true, ['amountPaise']),
      ...Array.from({ length: 20 }, () => e(0.92, true)),
      ...Array.from({ length: 10 }, (_, i) => e(0.87, false, i < 3 ? ['txnAt'] : [], 'bill')),
    ];
    const r = accuracyReport(rows);
    expect(r.entries).toBe(71);
    expect(r.byKind).toEqual({ bill: 10, screenshot: 61 });
    expect(r.fields.find((f) => f.field === 'amountPaise')!.corrected).toBe(1);
    expect(r.fields.find((f) => f.field === 'txnAt')!.corrected).toBe(3);
    expect(r.auto).toEqual({ n: 61, corrected: 1, rate: 1 / 61 });
    expect(r.bands.find((b) => b.from === 0.85)!.rate).toBeCloseTo(0.3);
    // 0.95+ (41, 1 corrected = 2.4%) is over 2% → no clean run from the top: no suggestion.
    expect(r.suggestedThreshold).toBeNull();
  });

  it('suggests the lowest level whose bands were almost never corrected', () => {
    const rows = [...Array.from({ length: 50 }, () => e(0.97, true)), ...Array.from({ length: 30 }, () => e(0.91, true)), ...Array.from({ length: 10 }, () => e(0.86, false, ['amountPaise']))];
    expect(accuracyReport(rows).suggestedThreshold).toBe(0.9);
  });

  it('a small band cannot vouch for a lower level', () => {
    const rows = [...Array.from({ length: 50 }, () => e(0.97, true)), ...Array.from({ length: 9 }, () => e(0.87, true))];
    expect(accuracyReport(rows).suggestedThreshold).toBe(0.95);
  });

  it('too few entries → no suggestion, no alert', () => {
    const r = accuracyReport(Array.from({ length: 5 }, () => e(0.97, true, ['utr'])));
    expect(r.suggestedThreshold).toBeNull();
    expect(accuracyAlertLines([{ name: 'Small firm', level: 0.9, r }])).toEqual([]);
  });

  it('a firm whose auto-approved entries are often corrected is reported with the level to use', () => {
    const rows = [...Array.from({ length: 40 }, () => e(0.97, true)), ...Array.from({ length: 30 }, (_, i) => e(0.91, true, i < 9 ? ['amountPaise'] : []))];
    const lines = accuracyAlertLines([{ name: 'Busy firm', level: 0.9, r: accuracyReport(rows) }]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Busy firm: 13% of auto-approved entries were corrected later \(9 of 70\); most often Amount\. Raise the auto-approve level from 0\.9 to 0\.95/);
  });

  it('reads a firm\'s own entries and edits from the database', async () => {
    const { transactions, transactionEdits } = await import('@ledgerlens/db');
    const cap = await newCapture({ status: 'extracted' });
    const [t] = await withFirm(firmId, (tx) => tx.insert(transactions).values({
      firmId, captureId: cap.id, clientId: g.clientId, clientGroupId: g.groupId, amountPaise: 50000, txnAt: new Date(), direction: 'outflow', provider: 'gpay', txnStatus: 'success',
      shortId: randomUUID().slice(0, 8), reviewState: 'auto_approved', overallConfidence: 0.95, modelUsed: 'mock', validationFlags: [],
    } as typeof transactions.$inferInsert).returning());
    await withFirm(firmId, (tx) => tx.insert(transactionEdits).values([
      { firmId, transactionId: t!.id, field: 'amountPaise', oldValue: '50000', newValue: '5000' },
      { firmId, transactionId: t!.id, field: 'narration', oldValue: null, newValue: 'tea' },
    ]));
    const rows = await firmReadEntries(firmId);
    const mine = rows.find((r) => r.confidence === 0.95)!;
    expect(mine).toEqual({ kind: 'screenshot', confidence: 0.95, auto: true, corrected: ['amountPaise'] });
  });
});
