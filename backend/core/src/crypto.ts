import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const VERSION = 'v1.';

function key(keyB64: string): Buffer {
  const k = Buffer.from(keyB64, 'base64');
  if (k.length !== 32) throw new Error('encryption key must be 32 bytes (base64)');
  return k;
}

/** AES-256-GCM. Output: "v1." + base64url(iv[12] | tag[16] | ciphertext). */
export function encryptSecret(plain: string, keyB64: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(keyB64), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return VERSION + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}

export function decryptSecret(blob: string, keyB64: string): string {
  if (!blob.startsWith(VERSION)) throw new Error('unsupported ciphertext version');
  const raw = Buffer.from(blob.slice(VERSION.length), 'base64url');
  if (raw.length < 28) throw new Error('ciphertext too short');
  const d = createDecipheriv('aes-256-gcm', key(keyB64), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

/** Constant-time comparison (hashes first, so unequal lengths don't leak timing). */
export function safeEqual(a: string | Buffer, b: string | Buffer): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb) && Buffer.byteLength(a) === Buffer.byteLength(b);
}

export function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}
