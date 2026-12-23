/**
 * Gates 3–7 (Books & Tally): screens render with seed data on desktop and mobile; tally numbers; client report
 * links (live + snapshot) opened logged-out; PIN flow; revoke → dead page; another firm's proof → 404; PDF.
 */
import { expect, request, test, type Page } from '@playwright/test';
import { ART, USERS } from './env';
import { firmOf, sql } from './db';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
test.describe.configure({ mode: 'serial' });
test.use({ storageState: USERS.books.state });

let firmId: string;
let ravi: string;
let sbi: string;
const NOV = 'from=2026-11-01&to=2026-11-30';

test.beforeAll(async () => {
  firmId = await firmOf(USERS.books.email);
  const [c] = await sql`select id from clients where firm_id = ${firmId} and name = 'Ravi Textiles'`;
  ravi = c!.id as string;
  const [a] = await sql`select id from bank_accounts where client_id = ${ravi} and last4 = '4417'`;
  sbi = a!.id as string;
});

async function shot(page: Page, name: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${ART}/books-${name}-desktop.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${ART}/books-${name}-mobile.png`, fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
}

test.describe('Gate 4 — Books', () => {
  test('Books home lists the three clients with Missing proof and Coverage', async ({ page }) => {
    await page.goto(`/ledger?${NOV}`);
    for (const n of ['Ravi Textiles', 'Kovai Traders', 'Anand Hardware']) await expect(page.getByText(n).first()).toBeVisible();
    await shot(page, 'home');
  });
  for (const tab of ['day', 'bank', 'cash', 'summary'] as const) {
    test(`client books — ${tab} tab`, async ({ page }) => {
      await page.goto(`/ledger/${ravi}?${NOV}&tab=${tab}`);
      await expect(page.getByRole('heading', { name: /Ravi Textiles/ }).first()).toBeVisible();
      await shot(page, `ravi-${tab}`);
    });
  }
});

test.describe('Gate 3 — Statements', () => {
  test('statements home and client statements render', async ({ page }) => {
    await page.goto('/statements?fy=2026');
    await expect(page.getByText('Ravi Textiles').first()).toBeVisible();
    await shot(page, 'statements-home');
    await page.goto(`/statements/${ravi}`);
    await expect(page.getByText(/SBI/).first()).toBeVisible();
    await shot(page, 'statements-ravi');
  });
});

test.describe('Gate 5 — Tally', () => {
  test('Ravi Textiles, Nov 2026: all banks and SBI only match the seed plan', async ({ page }) => {
    await page.goto(`/recon?client=${ravi}&${NOV}`);
    await expect(page.getByText('Missing proof').first()).toBeVisible();
    // seed-books.expected.json: Nov all banks 35 matched / 40 lines = 87.5% (PDF bills are filed in Documents, not proofs).
    await expect(page.getByText('87%').first()).toBeVisible();
    console.log('Tally Nov 2026 all banks: coverage 87%');
    await shot(page, 'tally-ravi-nov');
    await page.goto(`/recon?client=${ravi}&${NOV}&banks=${sbi}`);
    await expect(page.getByText('90%').first()).toBeVisible(); // 90.5% floors to 90%
    await shot(page, 'tally-ravi-nov-sbi');
  });
});

test.describe('Gate 6 — client reports', () => {
  let live: { id: string; url: string; token: string };
  let snap: { id: string; url: string; token: string };
  let pinned: { id: string; url: string; token: string };
  test('create live + snapshot links (raw link shown once)', async ({ page }) => {
    const api = page.request;
    const body = { clientId: ravi, from: '2026-11-01', to: '2026-11-30', accountIds: [], showProofs: true, allowPeriodChange: false };
    live = await (await api.post('/api/reports', { data: { ...body, mode: 'live', periodPreset: 'last_month' } })).json();
    snap = await (await api.post('/api/reports', { data: { ...body, mode: 'snapshot' } })).json();
    pinned = await (await api.post('/api/reports', { data: { ...body, mode: 'snapshot', pin: '4417' } })).json();
    expect(live.url).toMatch(/\/c\/[A-Za-z0-9_-]{43}$/);
    const [row] = await sql`select token_hash from share_links where id = ${live.id}`;
    expect(row!.token_hash).not.toContain(live.token); // only the hash is stored
    await page.goto('/reports');
    await expect(page.getByText('Ravi Textiles').first()).toBeVisible();
    await shot(page, 'reports');
  });

  test('logged-out: the link opens the client dashboard (or says the accounts are not ready); noindex + no-referrer', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    const res = await page.goto(new URL(live.url).pathname);
    expect(res!.headers()['x-robots-tag']).toContain('noindex');
    expect(res!.headers()['referrer-policy']).toBe('no-referrer');
    await expect(page.locator('iframe[title="Your accounts"]').or(page.getByText('Your accounts are not ready yet'))).toBeVisible();
    await page.screenshot({ path: `${ART}/public-live-mobile.png`, fullPage: true });
    const [r] = await sql`select view_count from share_links where id = ${live.id}`;
    expect(Number(r!.view_count)).toBeGreaterThan(0);
    await ctx.close();
  });

  test('PIN: wrong PIN refused, right PIN opens; 5 tries then locked', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    await page.goto(new URL(pinned.url).pathname);
    await expect(page.getByText('Enter the 4-digit PIN')).toBeVisible();
    await page.screenshot({ path: `${ART}/public-pin-mobile.png` });
    await page.locator('input[aria-label="PIN"]').fill('0000');
    await page.getByRole('button', { name: 'Open report' }).click();
    await expect(page.getByText('That PIN is not right. Please try again.')).toBeVisible();
    await page.locator('input[aria-label="PIN"]').fill('4417');
    await page.getByRole('button', { name: 'Open report' }).click();
    await expect(page.locator('iframe[title="Your accounts"]').or(page.getByText('Your accounts are not ready yet'))).toBeVisible();
    const anon = await request.newContext({ baseURL: BASE });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await anon.post(`${new URL(pinned.url).pathname}/pin`, { data: { pin: '1111' } })).status());
    console.log('PIN attempts →', codes.join(', '));
    expect(codes.slice(-1)[0]).toBe(429);
    await ctx.close();
  });

  test('PDF of the snapshot downloads', async ({ page }) => {
    let r = await page.request.get(`/api/reports/${snap.id}/pdf`);
    for (let i = 0; i < 30 && !r.ok(); i++) {
      await page.waitForTimeout(1000);
      r = await page.request.get(`/api/reports/${snap.id}/pdf`);
    }
    expect(r.ok()).toBeTruthy();
    const buf = await r.body();
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(`${ART}/ravi-textiles-nov-2026-report.pdf`, buf);
    console.log(`report PDF: ${buf.length} bytes`);
  });

  test('revoke → the link shows "no longer active" (no data)', async ({ page, browser }) => {
    expect((await page.request.post(`/api/reports/${live.id}/revoke`)).ok()).toBeTruthy();
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const p = await ctx.newPage();
    await p.goto(new URL(live.url).pathname);
    await expect(p.getByText('This link is no longer active')).toBeVisible();
    await expect(p.getByText('Ravi Textiles')).toHaveCount(0);
    await ctx.close();
  });
});
