import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['backend/app-modules', 'backend/config', 'backend/core', 'backend/db', 'backend/server', 'backend/worker', 'frontend/ui'],
  },
});
