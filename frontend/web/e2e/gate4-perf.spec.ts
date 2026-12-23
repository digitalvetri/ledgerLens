import { expect, test } from '@playwright/test';
import { USERS } from './env';
import { firmOf, sql } from './db';

// No trace: recording one snapshots the page at every wheel step, on the thread being timed.
test.use({ storageState: USERS.bulk.state, trace: 'off' });
// Performance is a production property: run against `next build && next start`, e.g. E2E_PERF_URL=http://localhost:3002.
const PERF = process.env.E2E_PERF_URL;

test('ledger with 20,000 rows: no long tasks > 50 ms while scrolling; filter < 300 ms (Gate 4.4)', async ({ page }) => {
  test.skip(!PERF, 'set E2E_PERF_URL to a production server');
  await page.setViewportSize({ width: 1440, height: 900 });
  // The day-by-day ledger of the bulk firm's company (all 20,000 entries are in the last 25 days).
  const [c] = await sql`select client_id from transactions where firm_id = ${await firmOf(USERS.bulk.email)} group by client_id order by count(*) desc limit 1`;
  // Entries held in Review are not in the Ledger.
  const [k] = await sql`select count(*)::int as n from transactions where client_id = ${c!.client_id} and review_state in ('auto_approved', 'approved')`;
  const all = new Intl.NumberFormat('en-IN').format(k!.n);
  expect(k!.n).toBeGreaterThan(15_000);
  // The 25 days may start in the month before.
  const day = (n: number) => new Date(Date.now() + 5.5 * 3600_000 - n * 86_400_000).toISOString().slice(0, 10);
  const ledger = `${PERF}/ledger/${c!.client_id}?from=${day(40)}&to=${day(0)}`;
  await page.goto(ledger);
  await expect(page.getByTestId('row-count')).toHaveText(all, { timeout: 30_000 });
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
  const rendered = await scroller.locator('[data-index]').count();
  console.log(`scroll: 60 wheel steps + jump to end; DOM rows rendered: ${rendered}; long tasks: ${longTasks.length} ${JSON.stringify(longTasks.map(Math.round))}`);
  expect(longTasks.filter((d) => d > 50)).toEqual([]);

  // Filter: the ledger filters in the browser; time from typing to the updated count.
  const t0 = Date.now();
  await page.getByLabel('Search the ledger').fill('Payee 5');
  await expect(page.getByTestId('row-count')).not.toHaveText(all);
  const ms = Date.now() - t0;
  console.log(`search over 20,000 rows → ${await page.getByTestId('row-count').textContent()} entries in ${ms} ms`);
  expect(ms).toBeLessThan(300);
});
