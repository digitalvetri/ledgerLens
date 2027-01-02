import { existsSync } from 'node:fs';
import type { NextConfig } from 'next';

// Monorepo: a single .env at the repo root (production injects real env vars instead).
const rootEnv = new URL('../../.env', import.meta.url).pathname;
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const config: NextConfig = {
  output: 'standalone',
  // Lets a local production build (perf tests) live beside `next dev` without the two fighting over .next.
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname,
  transpilePackages: ['@ledgerlens/ui', '@ledgerlens/modules', '@ledgerlens/core', '@ledgerlens/db', '@ledgerlens/config', '@ledgerlens/server'],
  serverExternalPackages: ['@node-rs/argon2', 'sharp', 'bullmq', 'ioredis', 'exceljs', 'pino', 'pdfkit', 'tesseract.js'],
  // Tools & Converters draws with bundled fonts (PDF editor, e-Sign); ship them with the standalone server.
  outputFileTracingIncludes: {
    '/api/tools/[[...path]]': ['../../backend/app-modules/tools/assets/fonts/*'],
    // Document formats: the PDF fonts (and engagement letter fonts) are read from disk at run time.
    '/api/work-docs/[...path]': ['../../backend/app-modules/work-docs/assets/**/*'],
  },
  poweredByHeader: false,
  // Hide the Next.js "N" developer button in `next dev` (errors still show as an overlay).
  devIndicators: false,
  typedRoutes: false,
  // The Connections page was removed: old tabs and bookmarks go to Settings instead of "Not found".
  redirects: async () => [{ source: '/settings/connections', destination: '/settings', permanent: false }],
  // Statement uploads (≤ 20 MB per file) pass through proxy.ts, which buffers bodies (default cap 10 MB).
  experimental: { proxyClientMaxBodySize: '101mb' },
};

export default config;
