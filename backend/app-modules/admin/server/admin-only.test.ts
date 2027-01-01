/** A page is not protected by its layout alone: every admin page and admin address must check for the platform admin itself. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const files = (dir: string, name: string) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith(name)).map((f) => ({ f, code: readFileSync(join(dir, f), 'utf8') }));

it('every /admin page checks for the admin itself', () => {
  const pages = files(fileURLToPath(new URL('../../../../frontend/web/app/(admin)', import.meta.url)), 'page.tsx');
  expect(pages.length).toBeGreaterThan(8);
  expect(pages.filter((p) => !p.code.includes('await requireSuperAdmin()')).map((p) => p.f)).toEqual([]);
});

it('every handler under /api/admin checks for the admin', () => {
  const routes = files(fileURLToPath(new URL('./routes/api/admin', import.meta.url)), 'route.ts');
  expect(routes.length).toBeGreaterThan(8);
  const open = routes.filter((r) => (r.code.match(/apiSuperAdmin\(\)/g) ?? []).length < (r.code.match(/export (const|async function) (GET|POST|PUT|PATCH|DELETE)\b/g) ?? []).length);
  expect(open.map((r) => r.f)).toEqual([]);
});
