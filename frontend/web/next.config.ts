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
  serverExternalPackages: ['@node-rs/argon2', 'sharp', 'bullmq', 'ioredis', 'exceljs', 'pino', 'pdfkit'],
  poweredByHeader: false,
  // Hide the Next.js "N" developer button in `next dev` (errors still show as an overlay).
  devIndicators: false,
  typedRoutes: false,
  // Statement uploads (≤ 20 MB per file) pass through proxy.ts, which buffers bodies (default cap 10 MB).
  experimental: { proxyClientMaxBodySize: '101mb' },
};

export default config;
