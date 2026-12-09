/**
 * Where the bundled fonts (Carlito, Tinos, Liberation Sans — backend/app-modules/tools/assets/fonts) are on disk.
 * TOOLS_FONT_DIR wins; otherwise the folder is looked up from the working directory (the repo root, or
 * frontend/web under `next dev` / the standalone server) and from this file's own location (tests, tsx).
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REL = 'backend/app-modules/tools/assets/fonts'
let cached: string | null = null

export function fontDir(): string {
  if (cached) return cached
  const candidates = [
    process.env.TOOLS_FONT_DIR,
    path.resolve(process.cwd(), REL),
    path.resolve(process.cwd(), '../..', REL),
    (() => { try { return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/fonts') } catch { return undefined } })(),
  ].filter((p): p is string => Boolean(p))
  cached = candidates.find((p) => existsSync(path.join(p, 'Carlito-Regular.ttf'))) ?? candidates[candidates.length - 1] ?? REL
  return cached
}
