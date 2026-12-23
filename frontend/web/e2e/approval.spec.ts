/** Registration approval: self-registered accounts wait for a platform admin; organization owners create members directly. */
import { expect, request, test } from '@playwright/test';
import { USERS } from './env';
import { sql } from './db';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
test.describe.configure({ mode: 'serial', timeout: 240_000 });
const stamp = Date.now();

async function signUpOrIn(path: 'sign-up' | 'sign-in', data: Record<string, string>) {
  const ctx = await request.newContext({ baseURL: BASE });
  for (let i = 0; ; i++) {
    const r = await ctx.post(path === 'sign-up' ? '/api/user-sign-up' : `/api/auth/${path}/email`, { data });
    if (r.status() !== 429 || i === 2) return { ctx, status: r.status() };
    await new Promise((res) => setTimeout(res, 61_000));
  }
}

test('self-registration waits for approval; admins are notified; approval unlocks the app', async () => {
  const email = `self-${stamp}@ledgerlens.test`;
  const { ctx, status } = await signUpOrIn('sign-up', { name: 'Self Registered', businessName: `Self Stores ${stamp}`, email, password: 'self-registered-1' });
  expect(status).toBe(201);
  const [u] = await sql`select id, approval_status from "user" where email = ${email}`;
  console.log('after sign-up:', u!.approval_status);
  expect(u!.approval_status).toBe('pending');

  const dash = await ctx.get('/dashboard', { maxRedirects: 0 });
  const onb = await ctx.get('/onboarding', { maxRedirects: 0 });
  const firm = await ctx.post('/api/firms', { data: { name: 'Sneaky Firm' } });
  console.log(`pending user: /dashboard → ${dash.status()} ${dash.headers().location}; /onboarding → ${onb.headers().location}; create firm → ${firm.status()}`);
  expect(dash.headers().location).toMatch(/\/pending$/);
  expect(onb.headers().location).toMatch(/\/pending$/);
  expect(firm.status()).toBe(403);
  expect(await (await ctx.get('/pending')).text()).toContain('Waiting for approval');

  await new Promise((r) => setTimeout(r, 1000));
  const mail = (await (await fetch(`http://localhost:18025/api/v1/search?query=${encodeURIComponent(`subject:"${email}"`)}`)).json()) as { messages_count: number };
  console.log('admin notification emails:', mail.messages_count);
  expect(mail.messages_count).toBeGreaterThanOrEqual(1);

  const admin = await request.newContext({ baseURL: BASE, storageState: USERS.admin.state });
  expect((await admin.post(`/api/admin/users/${u!.id}`, { data: { action: 'approve' } })).status()).toBe(200);
  const after = await ctx.get('/dashboard', { maxRedirects: 0 });
  console.log(`after approval: /dashboard → ${after.status()} ${after.headers().location ?? ''}`);
  expect(after.headers().location).toMatch(/\/my$/); // its own User login, never a company
  expect((await ctx.post('/api/firms', { data: { name: `Approved Firm ${stamp}` } })).status()).toBe(403);
});

test('rejected registration stays locked out', async () => {
  const email = `reject-${stamp}@ledgerlens.test`;
  const { ctx } = await signUpOrIn('sign-up', { name: 'Rejected', businessName: 'Rejected Stores', email, password: 'rejected-user-1' });
  const [u] = await sql`select id from "user" where email = ${email}`;
  const admin = await request.newContext({ baseURL: BASE, storageState: USERS.admin.state });
  expect((await admin.post(`/api/admin/users/${u!.id}`, { data: { action: 'reject' } })).status()).toBe(200);
  const login = await signUpOrIn('sign-in', { email, password: 'rejected-user-1' });
  const page = await (await login.ctx.get('/pending')).text();
  console.log('rejected user sees:', page.includes('not approved') ? '“Registration not approved”' : '??');
  expect(page).toContain('not approved');
  void ctx;
});

test('organization owner creates a member — usable immediately, no approval', async () => {
  const owner = await request.newContext({ baseURL: BASE, storageState: USERS.b.state });
  const email = `member-${stamp}@ledgerlens.test`;
  const r = await owner.post('/api/members/create', { data: { name: 'Daily Staff', email, role: 'staff', password: 'daily-staff-pass-1' } });
  console.log('owner creates member →', r.status(), await r.json());
  expect(r.status()).toBe(201);
  const [u] = await sql`select approval_status from "user" where email = ${email}`;
  expect(u!.approval_status).toBe('approved');
  const { ctx, status } = await signUpOrIn('sign-in', { email, password: 'daily-staff-pass-1' });
  expect(status).toBe(200);
  const dash = await ctx.get('/dashboard', { maxRedirects: 0 });
  console.log('member /dashboard →', dash.status());
  expect(dash.status()).toBe(200);
  const staff = await ctx.post('/api/members/create', { data: { name: 'X', email: `x-${stamp}@ledgerlens.test`, role: 'staff' } });
  console.log('staff member tries to create accounts →', staff.status());
  expect(staff.status()).toBe(404);
});

test('sign-in asks Company or User; only User can create an account', async ({ page, request: anon }) => {
  await page.goto(`${BASE}/sign-in`);
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await page.getByRole('link', { name: 'Company', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Company sign in' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create an account' })).toHaveCount(0);
  await page.goto(`${BASE}/sign-in`);
  await page.getByRole('link', { name: 'User', exact: true }).click();
  await page.getByRole('link', { name: 'Create an account' }).click();
  await page.getByLabel('Your name').fill('Screen User');
  await page.getByLabel('Business name').fill(`Screen Stores ${stamp}`);
  await page.getByLabel('Email').fill(`screen-${stamp}@ledgerlens.test`);
  await page.getByLabel('Password').fill('screen-user-pass-1');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL('**/pending');
  // The old open door: registering directly, which could become a company.
  const r = await anon.post(`${BASE}/api/auth/sign-up/email`, { data: { name: 'Direct', email: `direct-${stamp}@ledgerlens.test`, password: 'direct-user-pass-1' } });
  expect(r.status()).toBe(403);
});
