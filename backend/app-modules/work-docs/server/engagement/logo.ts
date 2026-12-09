/**
 * A layout's "logo" string → image bytes for pdfkit (AuditOS modules/pdf/logo.ts).
 * `data:image/...;base64,` is decoded; `/name.png` is read from work-docs/assets/logos (confined there).
 * Anything else, or a missing file, gives null: a PDF renders without a logo rather than failing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { FONTS_DIR } from '../lib/fonts';

const ASSETS_ROOT = resolve(FONTS_DIR, '..', 'logos');
const DATA_URL_RE = /^data:image\/(png|jpe?g|webp);base64,(.+)$/;
const ALLOWED_EXT = new Set(['png', 'jpg', 'jpeg', 'webp']);

export function resolveLogoBuffer(logo: string | null | undefined): Buffer | null {
  const src = typeof logo === 'string' ? logo.trim() : '';
  if (!src) return null;
  const m = DATA_URL_RE.exec(src);
  if (m) {
    try {
      return Buffer.from(m[2]!, 'base64');
    } catch {
      return null;
    }
  }
  if (src.startsWith('/')) {
    const name = basename(src);
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    if (!ALLOWED_EXT.has(ext)) return null;
    const full = join(ASSETS_ROOT, name);
    if (!full.startsWith(ASSETS_ROOT) || !existsSync(full)) return null;
    try {
      return readFileSync(full);
    } catch {
      return null;
    }
  }
  return null;
}
