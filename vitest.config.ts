import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['backend/app-modules', 'backend/config', 'backend/core', 'backend/db', 'backend/server', 'backend/worker', 'frontend/ui'],
    // `pnpm test:coverage` (CI): how much of the code the tests run. The floors stop coverage from silently dropping;
    // raise them as tests are added, never lower them to make a run pass.
    coverage: {
      provider: 'v8',
      include: ['backend/*/src/**/*.ts', 'backend/app-modules/**/server/**/*.ts'],
      exclude: ['**/*.test.ts', '**/testkit/**', '**/__fixtures__/**', '**/scripts/**', '**/routes/**/route.ts', '**/clientDashboardClient.ts' /* runs only in the browser (embedded as text) */],
      reporter: ['text-summary', 'json-summary'],
      reportsDirectory: '.artifacts/coverage',
      // 2026-12-21 run: statements 74.2, branches 65.2, functions 74.3, lines 78.5
      thresholds: { statements: 77, branches: 67, functions: 78, lines: 81 },
    },
  },
});
