import { randomBytes } from 'node:crypto';

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Unbiased crypto-random base62 id (rejection sampling). */
export function shortId(len = 8): string {
  let out = '';
  while (out.length < len) {
    for (const b of randomBytes(len * 2)) {
      if (b < 248) out += BASE62[b % 62]; // 248 = 62 * 4
      if (out.length === len) break;
    }
  }
  return out;
}

/** 4-char lowercase id used in export file names (Windows file systems are case-insensitive). */
export function groupShortId(): string {
  const alpha = '0123456789abcdefghijklmnopqrstuvwxyz';
  let out = '';
  while (out.length < 4) for (const b of randomBytes(8)) if (b < 252 && out.length < 4) out += alpha[b % 36];
  return out;
}
