import { expect, test } from '@playwright/test';
import { USERS } from './env';

test.use({ storageState: USERS.bulk.state });
// Performance is a production property: run against `next build && next start`, e.g. E2E_PERF_URL=http://localhost:3002.
const PERF = process.env.E2E_PERF_URL;

test('ledger with 20,000 rows: no long tasks > 50 ms while scrolling; filter < 300 ms (Gate 4.4)', async ({ page }) => {
  test.skip(!PERF, 'set E2E_PERF_URL to a production server');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${PERF}/ledger`);
  await expect(page.getByTestId('row-count')).toHaveText('20,000', { timeout: 30_000 });
  await page.waitForLoadState('networkidle'); // measure scrolling, not hydration
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    (window as unknown as { __lt: number[] }).__lt = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (window as unknown as { __lt: number[] }).__lt.push(e.duration))).observe({ type: 'longtask', buffered: false });
  });
  const scroller = page.getByTestId('ledger-scroll');
  await scroller.hover();
  for (let i = 0; i < 60; i++) {
    await page.mouse.wheel(0, 1200);
    await page.waitForTimeout(16);
  }
  await page.evaluate(() => document.querySelector('[data-testid="ledger-scroll"]')!.scrollTo({ top: 1e9 }));
  await page.waitForTimeout(500);
  const longTasks = await page.evaluate(() => (window as unknown as { __lt: number[] }).__lt);
  const rendered = await scroller.locator('[role="row"]').count();
  console.log(`scroll: 60 wheel steps + jump to end; DOM rows rendered: ${rendered}; long tasks: ${longTasks.length} ${JSON.stringify(longTasks.map(Math.round))}`);
  expect(longTasks.filter((d) => d > 50)).toEqual([]);

  // Filter: server query time (reported by the page) and end-to-end time to updated table.
  const t0 = Date.now();
  await page.goto(`${PERF}/ledger?state=needs_review`);
  await expect(page.getByTestId('row-count')).toHaveText('400');
  const e2e = Date.now() - t0;
  const q = Number((await page.getByTestId('query-ms').textContent())!.replace(/\D/g, ''));
  console.log(`filter state=needs_review over 20,000 rows: server query ${q} ms, full navigation ${e2e} ms`);
  expect(q).toBeLessThan(300);
});
