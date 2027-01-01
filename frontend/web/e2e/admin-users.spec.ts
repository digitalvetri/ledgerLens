/** Platform admin: complete user + firm management (/admin). */
import { expect, request, test } from '@playwright/test';
import { ART, USERS } from './env';
import { firmOf, sql } from './db';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
test.describe.configure({ mode: 'serial', timeout: 240_000 });

const stamp = Date.now();
const NEW = { name: 'Priya Accountant', email: `priya-${stamp}@ledgerlens.test`, password: 'priya-initial-pass-1' };
let newUserId = '';

/** Sign-in is rate-limited to 5/min per IP (§15) — the helper waits out a 429 instead of failing the test. */
const signIn = async (email: string, password: string) => {
  const ctx = await request.newContext({ baseURL: BASE });
  for (let i = 0; ; i++) {
    const r = await ctx.post('/api/auth/sign-in/email', { data: { email, password } });
    if (r.status() !== 429 || i === 2) return { ctx, status: r.status(), body: await r.json().catch(() => ({})) };
    await new Promise((res) => setTimeout(res, 61_000));
  }
};

test('non-admins cannot see or use the admin area', async () => {
  const a = await request.newContext({ baseURL: BASE, storageState: USERS.a.state });
  const page = await a.get('/admin', { maxRedirects: 0 });
  const api = await a.post('/api/admin/users', { data: { name: 'x', email: 'x@y.test' } });
  console.log(`firm owner (not platform admin): GET /admin → ${page.status()}, POST /api/admin/users → ${api.status()}`);
  expect(page.status()).toBe(307); // sent to their own home, never a dead end
  expect(page.headers().location).toMatch(/\/dashboard$/);
  expect(api.status()).toBe(404);
  // Each page checks by itself: asking for the page without its layout must not get the data.
  for (const [path, leaf] of [['/admin/users', 'users'], ['/admin/firms', 'firms']] as const) {
    const tree = ['', { children: ['(admin)', { children: ['admin', { children: [leaf, { children: ['__PAGE__', {}, null, 'refetch'] }, null, null] }, null, null] }, null, null] }, null, null];
    const r = await a.get(path, { headers: { RSC: '1', 'Next-Router-State-Tree': encodeURIComponent(JSON.stringify(tree)) } });
    expect(await r.text()).not.toMatch(/@ledgerlens\.test|firm_id/);
  }
});

test('create a user with a password and add them to a firm', async () => {
  const admin = await request.newContext({ baseURL: BASE, storageState: USERS.admin.state });
  const firmB = await firmOf(USERS.b.email);
  const r = await admin.post('/api/admin/users', { data: { ...NEW, platformRole: 'user', firmId: firmB, firmRole: 'staff' } });
  const body = await r.json();
  console.log('create user →', r.status(), body);
  expect(r.status()).toBe(201);
  newUserId = body.id;
  const [m] = await sql`select m.role, m.status from memberships m where m.user_id = ${newUserId} and m.firm_id = ${firmB}`;
  expect(m).toMatchObject({ role: 'staff', status: 'active' });
  const login = await signIn(NEW.email, NEW.password);
  console.log('new user can sign in →', login.status);
  expect(login.status).toBe(200);
});

test('create a user without a password → setup email is sent', async () => {
  const admin = await request.newContext({ baseURL: BASE, storageState: USERS.admin.state });
  const email = `noPass-${stamp}@ledgerlens.test`.toLowerCase();
  const r = await admin.post('/api/admin/users', { data: { name: 'No Password Yet', email } });
  expect(r.status()).toBe(201);
  expect((await r.json()).setupEmailSent).toBe(true);
  await new Promise((res) => setTimeout(res, 1500));
  const mail = (await (await fetch(`http://localhost:18025/api/v1/search?query=to:${encodeURIComponent(email)}`)).json()) as { messages_count: number; messages: { Subject: string }[] };
  console.log(`setup email to ${email}: ${mail.messages_count} message(s) — “${mail.messages[0]?.Subject}”`);
  expect(mail.messages_count).toBeGreaterThanOrEqual(1);
});

test('ban signs the user out and blocks sign-in; unban restores access', async () => {
  const admin = await request.newContext({ baseURL: BASE, storageState: USERS.admin.state });
  const ban = await admin.post(`/api/admin/users/${newUserId}`, { data: { action: 'ban', reason: 'left the firm' } });
  expect(ban.status()).toBe(200);
  const blocked = await signIn(NEW.email, NEW.password);
  console.log('banned user sign-in →', blocked.status, blocked.body.message ?? blocked.body.code);
  expect(blocked.status).toBe(403);
  const unban = await admin.post(`/api/admin/users/${newUserId}`, { data: { action: 'unban' } });
  expect(unban.status()).toBe(200);
});

test('admin sets a new password; profile edit; platform role', async () => {
  const admin = await request.newContext({ baseURL: BASE, storageState: USERS.admin.state });
  expect((await admin.post(`/api/admin/users/${newUserId}`, { data: { action: 'set_password', password: 'priya-new-pass-2026' } })).status()).toBe(200);
  const ok = await signIn(NEW.email, 'priya-new-pass-2026');
  console.log('sign-in with admin-set password →', ok.status);
  expect(ok.status).toBe(200);
  expect((await admin.post(`/api/admin/users/${newUserId}`, { data: { action: 'update', name: 'Priya S.' } })).status()).toBe(200);
  expect((await admin.post(`/api/admin/users/${newUserId}`, { data: { action: 'set_role', role: 'admin' } })).status()).toBe(200);
  const [u] = await sql`select name, role from "user" where id = ${newUserId}`;
  console.log('after edit + role change:', u);
  expect(u).toMatchObject({ name: 'Priya S.', role: 'admin' });
  expect((await admin.post(`/api/admin/users/${newUserId}`, { data: { action: 'set_role', role: 'user' } })).status()).toBe(200);
});

test('firm lifecycle: create with owner, last-owner guard, delete user/firm', async () => {
  const admin = await request.newContext({ baseURL: BASE, storageState: USERS.admin.state });
  const f = await admin.post('/api/admin/firms', { data: { name: `Admin Test Firm ${stamp}`, ownerEmail: NEW.email } });
  const { id: firmId } = await f.json();
  console.log('create firm →', f.status());
  expect(f.status()).toBe(201);

  const [own] = await sql`select id from memberships where firm_id = ${firmId} and user_id = ${newUserId}`;
  const demote = await admin.patch(`/api/admin/memberships/${own!.id}`, { data: { firmId, role: 'staff' } });
  console.log('demote the only owner →', demote.status(), (await demote.json()).error);
  expect(demote.status()).toBe(409);
  const delUser = await admin.delete(`/api/admin/users/${newUserId}`);
  console.log('delete user who is sole owner →', delUser.status(), (await delUser.json()).error);
  expect(delUser.status()).toBe(409);

  // add a second owner, then the guard lets the first be demoted
  expect((await admin.post('/api/admin/memberships', { data: { firmId, email: USERS.b.email, role: 'owner' } })).status()).toBe(201);
  expect((await admin.patch(`/api/admin/memberships/${own!.id}`, { data: { firmId, role: 'viewer' } })).status()).toBe(200);

  expect((await admin.patch(`/api/admin/firms/${firmId}`, { data: { status: 'suspended' } })).status()).toBe(200);
  const [st] = await sql`select status from firms where id = ${firmId}`;
  expect(st!.status).toBe('suspended');

  const wrong = await admin.delete(`/api/admin/firms/${firmId}`, { data: { confirmName: 'nope' } });
  expect(wrong.status()).toBe(400);
  const gone = await admin.delete(`/api/admin/firms/${firmId}`, { data: { confirmName: `Admin Test Firm ${stamp}` } });
  console.log('delete firm (typed name) →', gone.status());
  expect(gone.status()).toBe(200);

  const delOk = await admin.delete(`/api/admin/users/${newUserId}`);
  console.log('delete user →', delOk.status());
  expect(delOk.status()).toBe(200);
  const [{ n }] = (await sql`select count(*)::int as n from "user" where id = ${newUserId}`) as unknown as [{ n: number }];
  expect(n).toBe(0);

  const log = await sql`select action from audit_log where firm_id is null and created_at > now() - interval '10 minutes' and (entity_id = ${newUserId} or entity_id = ${firmId}) order by created_at`;
  console.log('platform audit:', log.map((r) => r.action).join(', '));
  expect(log.map((r) => r.action)).toEqual(expect.arrayContaining(['admin.user_create', 'admin.user_ban', 'admin.user_unban', 'admin.user_set_password', 'admin.firm_create', 'admin.licence_suspended', 'admin.firm_delete', 'admin.user_delete']));
});

test('a platform admin with no organization lands on /admin, never on firm onboarding', async () => {
  const admin = await request.newContext({ baseURL: BASE, storageState: USERS.admin.state });
  const email = `ops-${stamp}@ledgerlens.test`;
  const r = await admin.post('/api/admin/users', { data: { name: 'Ops Admin', email, password: 'ops-admin-pass-2026', platformRole: 'admin' } });
  expect(r.status()).toBe(201);
  const { ctx, status } = await signIn(email, 'ops-admin-pass-2026');
  expect(status).toBe(200);
  const dash = await ctx.get('/dashboard', { maxRedirects: 0 });
  const onb = await ctx.get('/onboarding', { maxRedirects: 0 });
  console.log(`firm-less platform admin: /dashboard → ${dash.status()} ${dash.headers().location}; /onboarding → ${onb.status()} ${onb.headers().location}`);
  expect(dash.headers().location).toMatch(/\/admin$/);
  expect(onb.headers().location).toMatch(/\/admin$/);
  expect((await ctx.get('/admin')).status()).toBe(200);
  await admin.delete(`/api/admin/users/${(await r.json()).id}`);
});

for (const width of [390, 1440]) {
  test(`admin screens ${width}px`, async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: USERS.admin.state, viewport: { width, height: 900 } });
    const page = await ctx.newPage();
    for (const [path, name, h] of [['/admin', 'overview', 'Overview'], ['/admin/users', 'users', /All logins/], ['/admin/firms', 'firms', /Organizations/], ['/admin/audit', 'audit', 'Audit log'], ['/admin/system', 'system', 'System']] as const) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1, name: h })).toBeVisible();
      await page.waitForLoadState('networkidle');
      const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      expect(sw, `${path} horizontal overflow`).toBeLessThanOrEqual(iw);
      await page.screenshot({ path: `${ART}/admin-${name}-${width}.png`, fullPage: true });
    }
    await page.goto('/admin/users');
    await page.getByRole('link', { name: /Kavitha Sharma/ }).first().click();
    await expect(page.getByRole('heading', { name: 'Platform role' })).toBeVisible();
    await page.screenshot({ path: `${ART}/admin-user-detail-${width}.png`, fullPage: true });
  });
}
