import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

process.loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url)));
// Tests use their own Redis DB so a running dev worker never picks up (and races) test jobs.
process.env.REDIS_URL = `${process.env.REDIS_URL!.replace(/\/\d+$/, '')}/1`;
process.env.LOG_LEVEL ??= 'warn';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./', import.meta.url)), 'server-only': fileURLToPath(new URL('./test/server-only.ts', import.meta.url)) } },
  test: { name: 'web', include: ['lib/**/*.test.ts', 'app/**/*.test.ts'], fileParallelism: false, testTimeout: 30000 },
});
