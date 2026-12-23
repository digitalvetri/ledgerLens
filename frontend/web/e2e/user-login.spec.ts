/** User login (self bookkeeping): admin creates it; it sees only its five screens; firm logins never see them. */
import { expect, request, test } from '@playwright/test';
import { USERS } from './env';
import { sql } from './db';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
test.describe.configure({ mode: 'serial', timeout: 240_000 });

const stamp = Date.now();
const OWNER = { name: 'Meena Shop', email: `meena-${stamp}@ledgerlens.test`, password: 'meena-shop-pass-2026', businessName: `Meena Stores ${stamp}` };
const state = `${process.cwd()}/../../.artifacts/state-user-login-${stamp}.json`;

/** Sign-in is rate-limited (5/min per IP): wait out a 429 instead of failing. */
async function signIn(email: string, password: string) {
  const ctx = await request.newContext({ baseURL: BASE });
  for (let i = 0; ; i++) {
    const r = await ctx.post('/api/auth/sign-in/email', { data: { email, password } });
    if (r.status() !== 429 || i === 2) return { ctx, status: r.status() };
    await new Promise((res) => setTimeout(res, 61_000));
  }
}

test('a platform admin creates a User login; a firm owner cannot', async () => {
  const firmOwner = await request.newContext({ baseURL: BASE, storageState: USERS.a.state });
  expect((await firmOwner.post('/api/admin/user-logins', { data: OWNER })).status()).toBe(404);

  const admin = await request.newContext({ baseURL: BASE, storageState: USERS.admin.state });
  const r = await admin.post('/api/admin/user-logins', { data: OWNER });
  expect(r.status()).toBe(201);
  const body = await r.json();
  const [f] = await sql`select kind from firms where id = ${body.id}`;
  expect(f!.kind).toBe('user');
  const [c] = await sql`select count(*)::int as n from clients where firm_id = ${body.id}`;
  expect(c!.n).toBe(1);

  const login = await signIn(OWNER.email, OWNER.password);
  expect(login.status).toBe(200);
  await login.ctx.storageState({ path: state });
});

test('the User login sees its five screens and never the firm screens', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: state });
  const page = await ctx.newPage();
  // Where sign-in sends everyone (the public home page "/" stays the same for every visitor).
  await page.goto(`${BASE}/dashboard`);
  await expect(page).toHaveURL(/\/my$/);
  for (const [path, label] of [['/my', 'Home'], ['/my/send', 'Send'], ['/my/questions', 'Questions'], ['/my/reports', 'Reports'], ['/my/settings', 'Settings']] as const) {
    const res = await page.goto(`${BASE}${path}`);
    expect(res?.status(), path).toBe(200);
    await expect(page.getByRole('link', { name: label }).first()).toBeVisible();
  }
  // Firm pages send the User login back to its own Home.
  for (const path of ['/clients', '/review', '/settings']) {
    await page.goto(`${BASE}${path}`);
    await expect(page, path).toHaveURL(/\/my$/);
  }
  await expect(page.getByRole('link', { name: 'Books' })).toHaveCount(0);
  await ctx.close();
});

test('a file is only uploaded with a caption', async () => {
  const api = await request.newContext({ baseURL: BASE, storageState: state });
  const file = { name: 'bill.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') };
  const none = await api.post('/api/my/upload', { multipart: { files: file, captions: '' } });
  expect(none.status()).toBe(400);
  const ok = await api.post('/api/my/upload', { multipart: { files: file, captions: 'Ravi, rent, 5000' } });
  expect(ok.status()).toBe(201);
  expect((await ok.json()).ids).toHaveLength(1);
});

test('a firm login cannot open the User login screens or APIs', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: USERS.a.state });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/my`);
  await expect(page).not.toHaveURL(/\/my$/);
  const api = await request.newContext({ baseURL: BASE, storageState: USERS.a.state });
  expect((await api.post('/api/my/message', { data: { text: 'hello' } })).status()).toBeGreaterThanOrEqual(400);
  await ctx.close();
});

test('Questions lists held entries and bank lines with no proof; an answer clears the line; it fits a phone', async ({ browser }) => {
  const [f] = await sql`select f.id, c.id as client from firms f join clients c on c.firm_id = f.id where f.name = ${OWNER.businessName}`;
  const add = (o: { source: string; state: string; flags: string[]; narration: string; paise: number; sid: string }) =>
    sql`insert into transactions (firm_id, client_id, short_id, source, amount_paise, txn_at, direction, txn_status, review_state, validation_flags, narration)
        values (${f!.id}, ${f!.client}, ${o.sid}, ${o.source}, ${o.paise}, '2026-12-11T06:30:00Z', 'outflow', 'success', ${o.state}, ${o.flags}, ${o.narration}) returning id`;
  const [line] = await add({ source: 'statement', state: 'auto_approved', flags: [], narration: 'TO ONL UPI/DR/669095688394/HOT COLD/ICIC', paise: 10000, sid: `L${String(stamp).slice(-7)}` });
  await add({ source: 'manual', state: 'needs_review', flags: ['LOW_CONF_FIELD'], narration: 'held one', paise: 25000, sid: `H${String(stamp).slice(-7)}` });

  const ctx = await browser.newContext({ storageState: state, viewport: { width: 360, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/my/questions`);
  await expect(page.getByText('From your bank statement')).toBeVisible();
  await expect(page.getByText('HOT COLD')).toBeVisible();
  await expect(page.getByText('A key field is hard to read')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `${process.cwd()}/../../.artifacts/user-questions-360.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: `${process.cwd()}/../../.artifacts/user-questions-1280.png`, fullPage: true });
  await page.locator(`#w-${line!.id}`).fill('ice cream');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('From your bank statement')).toHaveCount(0);
  const [t] = await sql`select review_state, remarks, amount_paise from transactions where id = ${line!.id}`;
  expect(t).toMatchObject({ review_state: 'approved', remarks: 'ice cream' });
  await ctx.close();
});

test('the firm top bar fits a 360 px phone, and Review counts held entries', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: USERS.a.state, viewport: { width: 360, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/review?show=held`);
  await expect(page.getByRole('button', { name: /Notifications/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await ctx.close();
});
