/** Tiny pure-Node PNG writer/reader used by the mock extractor, tests, seed scripts and e2e. */
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const MOCK_KEYWORD = 'll-mock';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function prng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 0x100000000;
  };
}

/**
 * Writes an RGB PNG whose pixels are a seeded 6×10 block pattern (so different seeds are perceptually
 * different — pHash distance ≫ 4) plus a tEXt chunk `ll-mock` carrying `text`.
 */
export function writePngWithText(text: string, opts: { width?: number; height?: number; seed?: number } = {}): Buffer {
  const w = opts.width ?? 240, h = opts.height ?? 400;
  const seed = opts.seed ?? createHash('sha256').update(text).digest().readUInt32BE(0);
  const rnd = prng(seed);
  const cols = 6, rows = 10;
  const blocks = Array.from({ length: cols * rows }, () => [rnd() * 255, rnd() * 255, rnd() * 255].map(Math.floor));
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    const by = Math.min(rows - 1, Math.floor((y / h) * rows));
    for (let x = 0; x < w; x++) {
      const bx = Math.min(cols - 1, Math.floor((x / w) * cols));
      const px = blocks[by * cols + bx]!;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = px[0]!; raw[o + 1] = px[1]!; raw[o + 2] = px[2]!;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    SIG,
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.concat([Buffer.from(MOCK_KEYWORD, 'latin1'), Buffer.from([0]), Buffer.from(text, 'utf8')])),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Reads the `ll-mock` text from a PNG tEXt chunk or a JPEG COM segment ("ll-mock:<text>"). */
export function readMockText(buf: Buffer): string | null {
  if (buf.length > 8 && buf.subarray(0, 8).equals(SIG)) {
    let o = 8;
    while (o + 8 <= buf.length) {
      const len = buf.readUInt32BE(o);
      const type = buf.toString('latin1', o + 4, o + 8);
      const data = buf.subarray(o + 8, o + 8 + len);
      if (type === 'tEXt') {
        const z = data.indexOf(0);
        if (z > 0 && data.toString('latin1', 0, z) === MOCK_KEYWORD) return data.subarray(z + 1).toString('utf8');
      }
      if (type === 'IEND') break;
      o += 12 + len;
    }
    return null;
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let o = 2;
    while (o + 4 <= buf.length && buf[o] === 0xff) {
      const marker = buf[o + 1]!;
      if (marker === 0xda || marker === 0xd9) break;
      const len = buf.readUInt16BE(o + 2);
      if (marker === 0xfe) {
        const s = buf.subarray(o + 4, o + 2 + len).toString('utf8');
        if (s.startsWith(`${MOCK_KEYWORD}:`)) return s.slice(MOCK_KEYWORD.length + 1);
      }
      o += 2 + len;
    }
  }
  return null;
}

/** Inserts (or replaces) the `ll-mock` tEXt chunk into an existing PNG — e.g. a rendered demo receipt. */
export function injectMockText(png: Buffer, text: string): Buffer {
  if (!png.subarray(0, 8).equals(SIG)) throw new Error('not a PNG');
  const ihdrEnd = 8 + 4 + 4 + png.readUInt32BE(8) + 4;
  const textChunk = chunk('tEXt', Buffer.concat([Buffer.from(MOCK_KEYWORD, 'latin1'), Buffer.from([0]), Buffer.from(text, 'utf8')]));
  return Buffer.concat([png.subarray(0, ihdrEnd), textChunk, png.subarray(ihdrEnd)]);
}
