import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { ART, USERS } from './env';

test.describe('Gate 1 — design system & shell', () => {
  for (const width of [390, 1440]) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`/ui-kit screenshot ${width}px ${scheme}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/ui-kit');
        await expect(page.getByRole('heading', { name: /Sovereign UI kit/ })).toBeVisible();
        await page.screenshot({ path: `${ART}/gate1-ui-kit-${width}-${scheme}.png`, fullPage: true });
      });
    }
  }

  test('axe-core: /ui-kit has 0 serious/critical violations', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/ui-kit');
    const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    console.log(`axe: ${res.violations.length} violations total; serious/critical: ${bad.length}`);
    for (const v of res.violations) console.log(`  [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} nodes)\n    ` + v.nodes.map((n) => n.html.slice(0, 160)).join('\n    '));
    expect(bad.map((v) => v.id)).toEqual([]);
  });

  test.describe('app shell — no horizontal scroll', () => {
    test.use({ storageState: USERS.a.state });
    for (const width of [360, 768, 1024, 1440]) {
      test(`${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        const results: string[] = [];
        for (const path of ['/dashboard', '/review', '/ledger', '/books', '/statements', '/reports', '/clients', '/recon', '/exports', '/settings', '/settings/api-keys']) {
          await page.goto(path);
          await page.waitForLoadState('networkidle');
          const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
          results.push(`${path}: scrollWidth=${sw} innerWidth=${iw} ${sw <= iw ? 'OK' : 'OVERFLOW'}`);
          if (path === '/dashboard') await page.screenshot({ path: `${ART}/gate1-shell-${width}.png` });
        }
        console.log(`[${width}px]\n  ` + results.join('\n  '));
        expect(results.filter((r) => r.endsWith('OVERFLOW'))).toEqual([]);
      });
    }
  });
});
