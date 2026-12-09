/**
 * The bundled fonts (work-docs/assets/fonts): Tinos / Carlito are metric twins of Times New Roman / Calibri for the
 * engagement letters' Word templates, Liberation Sans for the PDFs. Read from disk by the PDF writers and served
 * to the screens at /api/work-docs/fonts/<file>.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function findFontsDir(): string {
  const here = (() => {
    try {
      return fileURLToPath(new URL('.', import.meta.url));
    } catch {
      return process.cwd();
    }
  })();
  const candidates = [
    resolve(here, '../../assets/fonts'),
    resolve(process.cwd(), 'backend/app-modules/work-docs/assets/fonts'),
    resolve(process.cwd(), '../../backend/app-modules/work-docs/assets/fonts'),
    resolve(process.cwd(), 'assets/fonts'),
  ];
  return candidates.find((p) => existsSync(join(p, 'Tinos-Regular.ttf'))) ?? candidates[0]!;
}

export const FONTS_DIR = findFontsDir();
export const fontPath = (file: string) => join(FONTS_DIR, file);

export function fontResponse(file: string): Response {
  if (!/^[A-Za-z0-9-]+\.ttf$/.test(file) || !existsSync(fontPath(file))) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(readFileSync(fontPath(file))), {
    headers: { 'content-type': 'font/ttf', 'cache-control': 'private, max-age=86400' },
  });
}
