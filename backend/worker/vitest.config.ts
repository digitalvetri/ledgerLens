import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { pointToTestDatabase } from '../test-database';

process.loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url)));
pointToTestDatabase();
// Tests use their own Redis DB so a running dev worker never picks up (and races) test jobs.
process.env.REDIS_URL = `${process.env.REDIS_URL!.replace(/\/\d+$/, '')}/1`;
process.env.LOG_LEVEL ??= 'warn';
process.env.EXTRACTOR = 'mock';
process.env.EMAIL_PROVIDER = process.env.EMAIL_PROVIDER === 'resend' ? 'log' : process.env.EMAIL_PROVIDER;

export default defineConfig({ test: { name: 'worker', include: ['src/**/*.test.ts'], fileParallelism: false, testTimeout: 60000, hookTimeout: 60000 } });
