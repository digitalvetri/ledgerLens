import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { pointToTestDatabase } from '../test-database';

process.loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url)));
pointToTestDatabase();
// Tests use their own Redis DB so a running dev worker never picks up (and races) test jobs.
process.env.REDIS_URL = `${process.env.REDIS_URL!.replace(/\/\d+$/, '')}/1`;
process.env.LOG_LEVEL ??= 'warn';

export default defineConfig({
  resolve: { alias: { 'server-only': fileURLToPath(new URL('./test/server-only.ts', import.meta.url)) } },
  test: { name: 'modules', include: ['*/server/**/*.test.ts'], fileParallelism: false, testTimeout: 30000 },
});
