/**
 * DCT perceptual hash (64-bit, 16 hex chars). Input: size×size 8-bit grayscale pixels (the worker resizes
 * with sharp: .resize(32, 32, { fit: 'fill' }).grayscale().raw()). Distance ≤ 4 ⇒ near-duplicate (§9.1).
 */

const cosTables = new Map<number, Float64Array>();
function cosTable(n: number) {
  let t = cosTables.get(n);
  if (!t) {
    t = new Float64Array(n * n);
    for (let u = 0; u < n; u++) for (let x = 0; x < n; x++) t[u * n + x] = Math.cos(((2 * x + 1) * u * Math.PI) / (2 * n));
    cosTables.set(n, t);
  }
  return t;
}

export function phashFromGray(pixels: Uint8Array | Buffer, size = 32): string {
  if (pixels.length < size * size) throw new Error(`phash: expected ${size * size} pixels, got ${pixels.length}`);
  const n = size;
  const c = cosTable(n);
  const k = 8;
  // separable 2-D DCT, only the k×k low-frequency block is needed
  const rows = new Float64Array(n * k); // [y][u]
  for (let y = 0; y < n; y++)
    for (let u = 0; u < k; u++) {
      let s = 0;
      for (let x = 0; x < n; x++) s += pixels[y * n + x]! * c[u * n + x]!;
      rows[y * k + u] = s;
    }
  const coeffs: number[] = [];
  for (let v = 0; v < k; v++)
    for (let u = 0; u < k; u++) {
      let s = 0;
      for (let y = 0; y < n; y++) s += rows[y * k + u]! * c[v * n + y]!;
      coeffs.push(s);
    }
  const ac = coeffs.slice(1);
  const sorted = [...ac].sort((a, b) => a - b);
  const median = (sorted[31]! + sorted[32]!) / 2;
  let bits = 0n;
  for (let i = 0; i < 64; i++) {
    const v = i === 0 ? coeffs[0]! : coeffs[i]!;
    bits = (bits << 1n) | (i > 0 && v > median ? 1n : 0n);
  }
  return bits.toString(16).padStart(16, '0');
}

const POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
export function hammingHex(a: string, b: string): number {
  if (a.length !== b.length) throw new Error('hammingHex: length mismatch');
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POP[parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16)]!;
  return d;
}
