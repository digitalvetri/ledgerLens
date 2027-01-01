import { existsSync } from 'node:fs';
import type { NextConfig } from 'next';

// Monorepo: a single .env at the repo root (production injects real env vars instead).
const rootEnv = new URL('../../.env', import.meta.url).pathname;
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const config: NextConfig = {
  // The live image needs the standalone copy. A local build in its own folder does not: it would pack every older build again (5 GB each).
  output: process.env.NEXT_DIST_DIR ? undefined : 'standalone',
  // Lets a local production build (perf tests) live beside `next dev` without the two fighting over .next.
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname,
  transpilePackages: ['@ledgerlens/ui', '@ledgerlens/modules', '@ledgerlens/core', '@ledgerlens/db', '@ledgerlens/config', '@ledgerlens/server'],
  serverExternalPackages: ['@node-rs/argon2', 'sharp', 'bullmq', 'ioredis', 'exceljs', 'pino', 'pdfkit', 'tesseract.js'],
  // Tools & Converters draws with bundled fonts (PDF editor, e-Sign); ship them with the standalone server.
  // Older builds beside the code must never be read or packed: each build would make the next one bigger.
  outputFileTracingExcludes: { '/*': ['./.next*/**/*'] },
  outputFileTracingIncludes: {
    '/api/tools/[[...path]]': ['../../backend/app-modules/tools/assets/fonts/*'],
    // Document formats: the PDF fonts (and engagement letter fonts) are read from disk at run time.
    '/api/work-docs/[...path]': ['../../backend/app-modules/work-docs/assets/**/*'],
  },
  poweredByHeader: false,
  // Hide the Next.js "N" developer button in `next dev` (errors still show as an overlay).
  devIndicators: false,
  typedRoutes: false,
  // Statement uploads (≤ 20 MB per file) pass through proxy.ts, which buffers bodies (default cap 10 MB).
  experimental: { proxyClientMaxBodySize: '101mb' },
};

export default config;
