import { expect, test, type Page } from '@playwright/test';
import { ART, USERS } from './env';
import { firmOf, sql } from './db';

test.use({ storageState: USERS.a.state });
test.describe.configure({ mode: 'serial' });

async function openQueue(page: Page) {
  await page.goto('/review');
  await expect(page.getByRole('heading', { name: /Review/ })).toBeVisible();
  await page.waitForLoadState('networkidle'); // keyboard handlers attach on hydration
  // Entries held only for a recheck (low confidence, UTR missing…) wait under "Held, needs a fix"; the demo data may
  // have only those, and they are approved the same way.
  if (!(await page.locator('img[alt^="Proof "]').count())) {
    await page.goto('/review?show=held');
    await page.waitForLoadState('networkidle');
  }
  return Number((await page.locator('h1 .num').first().textContent()) ?? '0');
}

test('approve with A (Gate 4.1)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = await openQueue(page);
  const alt = await page.locator('img[alt^="Proof "]').first().getAttribute('alt');
  await page.keyboard.press('Escape');
  await page.keyboard.press('a');
  await expect(page.locator('h1 .num').first()).toHaveText(String(before - 1));
  const shortId = alt!.replace('Proof ', '');
  const [r] = await sql`select review_state from transactions where short_id = ${shortId} and firm_id = ${await firmOf(USERS.a.email)}`;
  console.log(`approve ${shortId} → review_state=${r!.review_state}`);
  expect(r!.review_state).toBe('approved');
});

test('edit a field then approve → transaction_edits row (Gate 4.1)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openQueue(page);
  const shortId = (await page.locator('img[alt^="Proof "]').first().getAttribute('alt'))!.replace('Proof ', '');
  await page.keyboard.press('e'); // jumps to the flagged field (whichever field this entry's flag is on)
  await expect.poll(() => page.evaluate(() => document.activeElement?.id ?? '')).toMatch(/^f-/);
  const amount = page.locator('#f-amount');
  await amount.fill('4321.50');
  await amount.press('Enter');
  await expect(page.getByText(`Approved · ${shortId}`)).toBeVisible();
  const edits = await sql`select e.field, e.old_value, e.new_value from transaction_edits e join transactions t on t.id = e.transaction_id where t.short_id = ${shortId} order by e.created_at`;
  console.log(`edits for ${shortId}:`, edits.map((e) => `${e.field}: ${e.old_value} → ${e.new_value}`));
  expect(edits.some((e) => e.field === 'amountPaise' && e.new_value === '432150')).toBe(true);
  expect(edits.some((e) => e.field === 'review_state' && e.new_value === 'approved')).toBe(true);
});

test('reject with R and mark duplicate with D (Gate 4.1)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const firm = await firmOf(USERS.a.email);
  for (const [key, state] of [['r', 'rejected'], ['d', 'duplicate']] as const) {
    await openQueue(page);
    const shortId = (await page.locator('img[alt^="Proof "]').first().getAttribute('alt'))!.replace('Proof ', '');
    await page.keyboard.press('Escape');
    await page.keyboard.press(key);
    await expect(page.getByText(new RegExp(`· ${shortId}`))).toBeVisible();
    const [r] = await sql`select review_state from transactions where short_id = ${shortId} and firm_id = ${firm}`;
    console.log(`${key.toUpperCase()} on ${shortId} → ${r!.review_state}`);
    expect(r!.review_state).toBe(state);
  }
});

test('keyboard-only review of 5 items (Gate 4.2)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const before = await openQueue(page);
  const firm = await firmOf(USERS.a.email);
  const log: string[] = [];
  // J/K navigation, ? help, then approve/reject — no mouse anywhere.
  await page.keyboard.press('Escape');
  await page.keyboard.press('j');
  await expect(page.getByText(/^2 of /)).toBeVisible();
  await page.keyboard.press('k');
  await expect(page.getByText(/^1 of /)).toBeVisible();
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  const actions = ['a', 'a', 'r', 'a', 'd'] as const;
  for (const k of actions) {
    const shortId = (await page.locator('img[alt^="Proof "]').first().getAttribute('alt'))!.replace('Proof ', '');
    await page.keyboard.press('Escape');
    const t0 = Date.now();
    await page.keyboard.press(k);
    await expect(page.locator('img[alt^="Proof "]').first()).not.toHaveAttribute('alt', `Proof ${shortId}`);
    const [r] = await sql`select review_state from transactions where short_id = ${shortId} and firm_id = ${firm}`;
    log.push(`${k.toUpperCase()} ${shortId} → ${r!.review_state} (${Date.now() - t0} ms to next item)`);
  }
  console.log(log.join('\n'));
  await expect(page.locator('h1 .num').first()).toHaveText(String(before - 5));
});

for (const width of [390, 1440]) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`screenshots Review + Ledger ${width}px ${scheme} (Gate 4.3)`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
      await page.goto('/review');
      await page.waitForLoadState('networkidle');
      await page.locator('#f-amount').blur({ timeout: 2000 }).catch(() => {}); // no amount box when the queue is empty
      await page.screenshot({ path: `${ART}/gate4-review-${width}-${scheme}.png`, fullPage: width < 640 });
      await page.goto('/ledger');
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${ART}/gate4-ledger-${width}-${scheme}.png` });
    });
  }
}
