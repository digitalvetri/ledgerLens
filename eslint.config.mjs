import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import nextPlugin from '@next/eslint-plugin-next';

export default tseslint.config(
  { ignores: ['**/node_modules', '**/.next', '**/.next-prod', '**/dist', '**/drizzle', '**/next-env.d.ts', '**/playwright-report', '**/test-results', '.artifacts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error',
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    files: ['frontend/web/**/*.{ts,tsx}', 'frontend/ui/**/*.tsx', 'backend/app-modules/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks, '@next/next': nextPlugin },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      ...nextPlugin.configs.recommended.rules,
      '@next/next/no-html-link-for-pages': 'off',
      // Full reloads are intentional after sign-in/out and firm switches (session-scoped server state) and for
      // file downloads served by API routes.
      '@next/next/no-location-assign-relative-destination': 'off',
    },
  },
  { files: ['docker/k6/**'], languageOptions: { globals: { __ENV: 'readonly', __VU: 'readonly', __ITER: 'readonly', open: 'readonly' } } },
  { files: ['backend/eval/**', '**/scripts/**', 'docker/**', '**/*.test.ts', '**/e2e/**'], rules: { 'no-console': 'off' } },
);
