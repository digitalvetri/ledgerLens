/**
 * Integration: capture → ingest-media → extract against real Postgres (RLS), Redis and S3.
 * Covers Gate 2.3 (capture row + stored object), Gate 3.3 (duplicate screenshot) and the bring-your-own-key hold/release.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { encryptSecret, MockExtractor, writeMockPng } from '@ledgerlens/core';
import { goodRaw } from '@ledgerlens/core/testutil';
import { captures, eq, firms, transactions, withFirm, closeAppDb } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { headObject, releaseAwaitingKey } from '@ledgerlens/server';
import { ingestMedia } from './processors/ingest';
import { processExtract } from './processors/extract';

const MSG_TS = new Date('2026-10-28T05:20:00Z'); // 10:50 IST, after the 10:41 on the screenshot

async function newCapture(firmId: string, g: { groupId: string; clientId: string }) {
  return withFirm(firmId, async (tx) => {
    const [c] = await tx
      .insert(captures)
      .values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `MSG${randomUUID().slice(0, 10)}`, senderName: 'Suresh', senderPhone: '+919876543210', messageTs: MSG_TS, rawMessage: { key: { id: 'x' } }, status: 'received' })
      .returning();
    return c!;
  });
}
const fakeDownload = (png: Buffer) => async () => ({ base64: png.toString('base64'), mimetype: 'image/png' });
const extractors = { primary: new MockExtractor({ modelName: 'claude-haiku-5-5' }), fallback: new MockExtractor({ modelName: 'claude-sonnet-5-5' }) };

let firmId: string;
let g: Awaited<ReturnType<typeof makeGroup>>;

beforeAll(async () => {
  ({ firmId } = await makeFirm());
  g = await makeGroup(firmId);
});
afterAll(async () => {
  await closeAppDb();
});

describe('capture pipeline', () => {
  it('ingests: stores normalized + original image and queues extract (Gate 2.3)', async () => {
    const c = await newCapture(firmId, g);
    const png = writeMockPng(goodRaw({ utr: '330111110001' }), { seed: 1 });
    const r = await ingestMedia(firmId, c.id, { download: fakeDownload(png) });
    expect(r).toHaveProperty('imageKey');
    const [row] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, c.id)));
    console.log('capture row:', { id: row!.id, status: row!.status, image_key: row!.imageKey, image_sha256: row!.imageSha256, image_phash: row!.imagePhash, bytes: row!.bytes });
    expect(row!.status).toBe('queued');
    expect(row!.imageKey).toMatch(new RegExp(`^${firmId}/${g.clientId}/2026/10/${c.id}\\.jpg$`));
    expect(await headObject(row!.imageKey!)).not.toBeNull();
    expect(await headObject(row!.originalKey!)).not.toBeNull();
  });

  it('extracts a clean screenshot → auto_approved with Haiku, money in paise', async () => {
    const c = await newCapture(firmId, g);
    await ingestMedia(firmId, c.id, { download: fakeDownload(writeMockPng(goodRaw({ utr: '330122220002' }), { seed: 2 })) });
    const out = await processExtract(firmId, c.id, extractors);
    expect(out).toMatchObject({ status: 'extracted', reviewState: 'auto_approved', modelUsed: 'claude-haiku-5-5' });
    const [t] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, c.id)));
    expect(t!.amountPaise).toBe(320000);
    expect(t!.utr).toBe('330122220002');
    expect(t!.direction).toBe('outflow');
    expect(t!.shortId).toMatch(/^[0-9A-Za-z]{8}$/);
  });

  it('low confidence on Haiku → Sonnet retry → auto_approved (model_used=sonnet)', async () => {
    const c = await newCapture(firmId, g);
    const png = writeMockPng(
      {
        default: goodRaw({ utr: '33013333000', field_confidence: { amount: 0.99, utr: 0.6, txn_datetime: 0.97, payer: 0.9, payee: 0.9, txn_status: 0.99 } }),
        'claude-sonnet-5-5': goodRaw({ utr: '330133330003' }),
      },
      { seed: 3 },
    );
    await ingestMedia(firmId, c.id, { download: fakeDownload(png) });
    const out = await processExtract(firmId, c.id, extractors);
    expect(out).toMatchObject({ status: 'extracted', reviewState: 'auto_approved', modelUsed: 'claude-sonnet-5-5' });
  });

  it('a blurred photo waits in Review even when every field reads as sure and the caption gives the amount', async () => {
    const c = await newCapture(firmId, g);
    await withFirm(firmId, (tx) => tx.update(captures).set({ caption: 'paid 3200' }).where(eq(captures.id, c.id)));
    await ingestMedia(firmId, c.id, { download: fakeDownload(writeMockPng(goodRaw({ utr: '330144440014', issues: ['blurry'] }), { seed: 14 })) });
    const out = await processExtract(firmId, c.id, extractors);
    expect(out).toMatchObject({ status: 'extracted', reviewState: 'needs_review' });
    expect((out as { flags: string[] }).flags).toContain('LOW_CONF_FIELD');
  });

  it('both models fail validation → needs_review with flags, never auto-approved', async () => {
    const c = await newCapture(firmId, g);
    await ingestMedia(firmId, c.id, { download: fakeDownload(writeMockPng(goodRaw({ utr: '3301444400', amount: '₹3,2OO' }), { seed: 4 })) });
    const out = await processExtract(firmId, c.id, extractors);
    expect(out.status).toBe('extracted');
    if (out.status !== 'extracted') return;
    expect(out.reviewState).toBe('needs_review');
    expect(out.flags).toEqual(expect.arrayContaining(['AMOUNT_MISSING', 'UTR_FORMAT']));
  });

  it('same screenshot posted twice → second is duplicate, no AI call (Gate 3.3)', async () => {
    const png = writeMockPng(goodRaw({ utr: '330155550005' }), { seed: 5 });
    const a = await newCapture(firmId, g);
    await ingestMedia(firmId, a.id, { download: fakeDownload(png) });
    await processExtract(firmId, a.id, extractors);
    const b = await newCapture(firmId, g);
    await ingestMedia(firmId, b.id, { download: fakeDownload(png) });
    const out = await processExtract(firmId, b.id, extractors);
    expect(out).toMatchObject({ status: 'extracted', reviewState: 'duplicate', modelUsed: 'none' });
    const rows = await withFirm(firmId, (tx) =>
      tx.select({ capture: transactions.captureId, utr: transactions.utr, review: transactions.reviewState, dupOf: transactions.duplicateOf }).from(transactions).where(eq(transactions.utr, '330155550005')),
    );
    console.log('duplicate rows:', rows);
    expect(rows).toHaveLength(2);
    const first = await withFirm(firmId, async (tx) => (await tx.select({ id: transactions.id }).from(transactions).where(eq(transactions.captureId, a.id)))[0]!.id);
    expect(rows.find((r) => r.capture === b.id)!.dupOf).toBe(first);
  });

  it('same screenshot sent again after the first was rejected → read as a new entry, not a duplicate', async () => {
    const png = writeMockPng(goodRaw({ utr: '330177770007' }), { seed: 7 });
    const a = await newCapture(firmId, g);
    await ingestMedia(firmId, a.id, { download: fakeDownload(png) });
    await processExtract(firmId, a.id, extractors);
    await withFirm(firmId, (tx) => tx.update(transactions).set({ reviewState: 'rejected' }).where(eq(transactions.captureId, a.id)));
    const b = await newCapture(firmId, g);
    await ingestMedia(firmId, b.id, { download: fakeDownload(png) });
    const out = await processExtract(firmId, b.id, extractors);
    expect(out).toMatchObject({ status: 'extracted', reviewState: 'auto_approved' });
    if (out.status === 'extracted') expect(out.modelUsed).not.toBe('none');
  });

  it('different image, same UTR → duplicate by UTR (checked before insert)', async () => {
    const a = await newCapture(firmId, g);
    await ingestMedia(firmId, a.id, { download: fakeDownload(writeMockPng(goodRaw({ utr: '330166660006' }), { seed: 6, width: 300 })) });
    await processExtract(firmId, a.id, extractors);
    const b = await newCapture(firmId, g);
    await ingestMedia(firmId, b.id, { download: fakeDownload(writeMockPng(goodRaw({ utr: '330166660006', remarks: 'resent' }), { seed: 99, width: 420, height: 900 })) });
    const out = await processExtract(firmId, b.id, extractors);
    expect(out).toMatchObject({ reviewState: 'duplicate' });
    if (out.status === 'extracted') expect(out.flags).toContain('DUP_UTR');
  });

  it('pHash near-duplicates: same template, different payments → not flagged; same amount with UTR cropped → review', async () => {
    // Same seed = identical pixels (pHash distance 0) but different tEXt bytes → different sha256.
    const a = await newCapture(firmId, g);
    await ingestMedia(firmId, a.id, { download: fakeDownload(writeMockPng(goodRaw({ utr: '330188880008', amount: '₹1,111.00' }), { seed: 42 })) });
    expect(await processExtract(firmId, a.id, extractors)).toMatchObject({ reviewState: 'auto_approved' });

    const other = await newCapture(firmId, g);
    await ingestMedia(firmId, other.id, { download: fakeDownload(writeMockPng(goodRaw({ utr: '330188880009', amount: '₹2,222.00' }), { seed: 42 })) });
    const o = await processExtract(firmId, other.id, extractors);
    expect(o).toMatchObject({ reviewState: 'auto_approved' });

    const cropped = await newCapture(firmId, g);
    await ingestMedia(firmId, cropped.id, { download: fakeDownload(writeMockPng(goodRaw({ utr: null, upi_txn_id: 'T2610281041', amount: '₹1,111.00' }), { seed: 42 })) });
    const r = await processExtract(firmId, cropped.id, extractors);
    expect(r).toMatchObject({ reviewState: 'needs_review' });
    if (r.status === 'extracted') expect(r.flags).toContain('DUP_IMAGE_SIMILAR');
  });

  it('two concurrent extractions of one capture → exactly one transaction', async () => {
    const c = await newCapture(firmId, g);
    await ingestMedia(firmId, c.id, { download: fakeDownload(writeMockPng(goodRaw({ utr: '330199990001' }), { seed: 77 })) });
    // (A running dev worker may also pick up the queued job — that's a third concurrent extractor.)
    const outs = await Promise.all([processExtract(firmId, c.id, extractors), processExtract(firmId, c.id, extractors)]);
    expect(outs.filter((o) => o.status === 'extracted').length).toBeLessThanOrEqual(1);
    let rows: { id: string }[] = [];
    for (let i = 0; i < 50 && rows.length === 0; i++) {
      rows = await withFirm(firmId, (tx) => tx.select({ id: transactions.id }).from(transactions).where(eq(transactions.captureId, c.id)));
      if (!rows.length) await new Promise((r) => setTimeout(r, 100));
    }
    expect(rows).toHaveLength(1);
  });

  it('non-payment image → not_payment, not charged', async () => {
    const c = await newCapture(firmId, g);
    await ingestMedia(firmId, c.id, { download: fakeDownload(writeMockPng({ ...goodRaw(), is_payment_screenshot: false }, { seed: 7 })) });
    expect(await processExtract(firmId, c.id, extractors)).toEqual({ status: 'not_payment' });
  });

  it('firm without an AI key → awaiting_key; saving a key releases it (BYOK)', async () => {
    const q = await makeFirm({ anthropicKeyEnc: null });
    const qg = await makeGroup(q.firmId);
    const c = await newCapture(q.firmId, qg);
    await ingestMedia(q.firmId, c.id, { download: fakeDownload(writeMockPng(goodRaw({ utr: '330177770008' }), { seed: 9 })) });
    const held = await processExtract(q.firmId, c.id, extractors);
    console.log('no key →', held);
    expect(held).toEqual({ status: 'awaiting_key' });
    const [row] = await withFirm(q.firmId, (tx) => tx.select({ s: captures.status }).from(captures).where(eq(captures.id, c.id)));
    expect(row!.s).toBe('awaiting_key');

    // Admin saves a key (Settings → API keys) → held captures go back to the queue.
    const released = await withFirm(q.firmId, async (tx) => {
      await tx.update(firms).set({ anthropicKeyEnc: encryptSecret('sk-ant-firm-own-key', process.env.ENCRYPTION_KEY!) }).where(eq(firms.id, q.firmId));
      return releaseAwaitingKey(tx, q.firmId);
    });
    console.log('released after key saved:', released);
    expect(released).toBe(1);
    const after = await processExtract(q.firmId, c.id, extractors);
    console.log('after key →', after.status);
    expect(after.status).toBe('extracted');
  });
});
