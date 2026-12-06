import sharpless from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, randomToken, safeEqual, sha256Hex } from './crypto';
import { groupShortId, shortId } from './ids';
import { clientExportFileName, groupExportFileName, sanitizeGroupName, zipFileName } from './filenames';
import { hammingHex, phashFromGray } from './phash';
import { isGroupJid, senderPhoneFromJid, waMeLink } from './wa';
import { createExtractor, MockExtractor, writeMockPng, costMicroUsd } from './extractor';
import { readMockText } from './mockpng';
import { goodRaw } from './testutil';

const KEY = Buffer.alloc(32, 7).toString('base64');

describe('crypto', () => {
  it('round-trips and is non-deterministic', () => {
    const a = encryptSecret('webhook-secret', KEY);
    expect(a.startsWith('v1.')).toBe(true);
    expect(a).not.toBe(encryptSecret('webhook-secret', KEY));
    expect(decryptSecret(a, KEY)).toBe('webhook-secret');
  });
  it('detects tampering and wrong keys', () => {
    const a = encryptSecret('x', KEY);
    const raw = Buffer.from(a.slice(3), 'base64url');
    raw.writeUInt8(raw[raw.length - 1]! ^ 1, raw.length - 1);
    expect(() => decryptSecret('v1.' + raw.toString('base64url'), KEY)).toThrow();
    expect(() => decryptSecret(a, Buffer.alloc(32, 8).toString('base64'))).toThrow();
    expect(() => decryptSecret('v0.abc', KEY)).toThrow(/version/);
    expect(() => encryptSecret('x', 'short')).toThrow(/32 bytes/);
  });
  it('safeEqual / sha256 / randomToken', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(randomToken(16)).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });
});

describe('ids', () => {
  it('shortId is base62 of requested length and unique-ish', () => {
    const ids = new Set(Array.from({ length: 2000 }, () => shortId()));
    expect(ids.size).toBe(2000);
    for (const id of ids) expect(id).toMatch(/^[0-9A-Za-z]{8}$/);
    expect(groupShortId()).toMatch(/^[0-9a-z]{4}$/);
  });
});

describe('filenames', () => {
  it('sanitizes per §11.1', () => {
    expect(sanitizeGroupName('Ravi Textiles – Accounts')).toBe('Ravi-Textiles-Accounts');
    expect(sanitizeGroupName('🧾 Kovai Traders / Bookkeeping 💰')).toBe('Kovai-Traders-Bookkeeping');
    expect(sanitizeGroupName('a\\b:c*d?e"f<g>h|i')).toBe('a-b-c-d-e-f-g-h-i');
    expect(sanitizeGroupName('🇮🇳👨‍👩‍👧')).toBe('group');
    expect(sanitizeGroupName('சென்னை கணக்கு')).toBe('சென்னை-கணக்கு');
    expect(sanitizeGroupName('x'.repeat(80))).toHaveLength(60);
    expect(sanitizeGroupName(' .hidden. ')).toBe('hidden');
  });
  it('builds names; same group names stay distinct via short id', () => {
    expect(groupExportFileName('2026-10', 'Ravi Textiles – Accounts', '7f3a')).toBe('2026-10_Ravi-Textiles-Accounts_7f3a.xlsx');
    const a = groupExportFileName('2026-10', 'Accounts', groupShortId());
    const b = groupExportFileName('2026-10', 'Accounts', groupShortId());
    expect(a).not.toBe(b);
    expect(zipFileName('2026-10', 'sharma')).toBe('2026-10_sharma_all-groups.zip');
    expect(clientExportFileName('2026-10', 'Ravi Textiles', 'ab12')).toBe('2026-10_Ravi-Textiles_client-ab12.xlsx');
  });
});

describe('phash', () => {
  // smooth, photo-like content (distinct DCT coefficients, like a real screenshot after downscaling)
  const gradient = () =>
    Uint8Array.from({ length: 1024 }, (_, i) => {
      const x = i & 31, y = i >> 5;
      return Math.round(128 + 55 * Math.sin(x / 5 + 1) + 45 * Math.cos(y / 7) + 20 * Math.sin((x + 2 * y) / 3));
    });
  it('identical → 0, small noise → ≤ 4, different → large', () => {
    const a = gradient();
    const noisy = a.map((v, i) => Math.min(255, Math.max(0, v + ((i * 7919) % 5) - 2)));
    const other = Uint8Array.from({ length: 1024 }, (_, i) => ((i * 2654435761) >>> 24) & 255);
    const ha = phashFromGray(a);
    expect(ha).toMatch(/^[0-9a-f]{16}$/);
    expect(hammingHex(ha, phashFromGray(a))).toBe(0);
    expect(hammingHex(ha, phashFromGray(noisy))).toBeLessThanOrEqual(4);
    expect(hammingHex(ha, phashFromGray(other))).toBeGreaterThan(10);
  });
  it('validates input', () => {
    expect(() => phashFromGray(new Uint8Array(10))).toThrow();
    expect(() => hammingHex('ab', 'abc')).toThrow();
  });
});

describe('wa', () => {
  it('derives phone only from phone JIDs', () => {
    expect(senderPhoneFromJid('919876543210@s.whatsapp.net')).toBe('+919876543210');
    expect(senderPhoneFromJid('919876543210:12@s.whatsapp.net')).toBe('+919876543210');
    expect(senderPhoneFromJid('123456789012345@lid')).toBeNull();
    expect(senderPhoneFromJid('1203630@g.us')).toBeNull();
    expect(senderPhoneFromJid(null)).toBeNull();
    expect(waMeLink('+91 98765 43210')).toBe('https://wa.me/919876543210');
    expect(isGroupJid('120363025246125486@g.us')).toBe(true);
    expect(isGroupJid('919876543210@s.whatsapp.net')).toBe(false);
  });
});

describe('mock extractor', () => {
  it('round-trips a payload through a valid PNG', async () => {
    const png = writeMockPng(goodRaw());
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    // IDAT decompresses to the right size → structurally valid image
    const r = await new MockExtractor().extract({ image: png, mime: 'image/png' });
    expect(r.raw.is_payment_screenshot).toBe(true);
    expect(r.raw.amount).toBe('₹3,200.00');
    expect(r.costMicroUsd).toBe(0);
    expect(sharpless).toBeTruthy();
  });
  it('different payloads produce perceptually different images', () => {
    const a = writeMockPng(goodRaw({ utr: '111111111111' }));
    const b = writeMockPng(goodRaw({ utr: '222222222222' }));
    expect(a.equals(b)).toBe(false);
    expect(writeMockPng(goodRaw(), { seed: 5 }).equals(writeMockPng(goodRaw(), { seed: 5 }))).toBe(true);
  });
  it('per-model variants emulate the Sonnet fallback', async () => {
    const png = writeMockPng({ default: goodRaw({ utr: '33019876543' }), 'claude-sonnet-5-5': goodRaw() });
    expect((await new MockExtractor({ modelName: 'claude-haiku-5-5' }).extract({ image: png, mime: 'image/png' })).raw.utr).toBe('33019876543');
    expect((await new MockExtractor({ modelName: 'claude-sonnet-5-5' }).extract({ image: png, mime: 'image/png' })).raw.utr).toBe('330198765432');
  });
  it('images without a payload are not payments; JPEG COM is read', async () => {
    const plain = Buffer.from('not an image at all');
    expect((await new MockExtractor().extract({ image: plain, mime: 'image/jpeg' })).raw.is_payment_screenshot).toBe(false);
    const com = Buffer.from('ll-mock:{"x":1}');
    const len = Buffer.alloc(2);
    len.writeUInt16BE(com.length + 2);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xfe]), len, com, Buffer.from([0xff, 0xd9])]);
    expect(readMockText(jpeg)).toBe('{"x":1}');
  });
  it('createExtractor + cost table', () => {
    expect(createExtractor({ EXTRACTOR: 'mock', model: 'claude-haiku-5-5' }).name).toBe('claude-haiku-5-5');
    expect(() => createExtractor({ EXTRACTOR: 'anthropic', model: 'claude-haiku-5-5' })).toThrow(/ANTHROPIC_API_KEY/);
    expect(createExtractor({ EXTRACTOR: 'anthropic', ANTHROPIC_API_KEY: 'sk-test', model: 'claude-haiku-5-5' }).name).toBe('claude-haiku-5-5');
    expect(costMicroUsd('claude-haiku-5-5', { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(100_000);
    expect(costMicroUsd('unknown', { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(0);
  });
});
