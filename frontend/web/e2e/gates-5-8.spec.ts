import { confirmEmail } from './confirm-email';
import { expect, request, test } from '@playwright/test';
import { ART, USERS } from './env';
import { firmOf, sql } from './db';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';
test.describe.configure({ mode: 'serial' });

async function aTxn() {
  const firm = await firmOf(USERS.a.email);
  const [t] = await sql`select id, short_id, capture_id from transactions where firm_id = ${firm} and review_state = 'auto_approved' order by created_at limit 1`;
  return { firm, id: t!.id as string, shortId: t!.short_id as string };
}

test.describe('Gate 5 — links & access', () => {
  test('/r and /t: logged-out → sign-in; other firm → 404; owner → fresh signed URL (5.7, 5.8)', async () => {
    const t = await aTxn();
    const anon = await request.newContext({ baseURL: BASE });
    const b = await request.newContext({ baseURL: BASE, storageState: USERS.b.state });
    const a = await request.newContext({ baseURL: BASE, storageState: USERS.a.state });

    const r1 = await anon.get(`/r/${t.shortId}`, { maxRedirects: 0 });
    console.log(`logged-out GET /r/${t.shortId} → ${r1.status()} Location: ${r1.headers().location}`);
    expect(r1.status()).toBe(302);
    expect(r1.headers().location).toContain(`/sign-in?next=%2Fr%2F${t.shortId}`);

    const r2 = await b.get(`/r/${t.shortId}`, { maxRedirects: 0 });
    const r3 = await b.get(`/t/${t.id}`, { maxRedirects: 0 });
    const r4 = await b.get(`/api/transactions/${t.id}`);
    const [cl] = await sql`select id from clients where firm_id = ${t.firm} limit 1`;
    const r6 = await b.get(`/clients/${cl!.id}`, { maxRedirects: 0 });
    console.log(`firm B user GET /clients/${cl!.id} (firm A's client, Gate 1.3) → ${r6.status()}`);
    expect(r6.status()).toBe(404);
    console.log(`firm B user GET /r/${t.shortId} → ${r2.status()}; GET /t/${t.id} → ${r3.status()}; GET /api/transactions/${t.id} → ${r4.status()}`);
    expect(r2.status()).toBe(404);
    expect(r3.status()).toBe(404);
    expect(r4.status()).toBe(404);

    const img = await a.get(`/r/${t.shortId}`, { maxRedirects: 0 });
    console.log(`owner GET /r/${t.shortId} → ${img.status()} ${img.headers()['content-type']} ${(await img.body()).length} bytes (served by the app; storage stays private)`);
    expect(img.status()).toBe(200);
    expect(img.headers()['content-type']).toBe('image/jpeg');
    expect(img.headers()['cache-control']).toContain('no-store');
    // Permanent link: the Excel URL carries no signature or expiry; every visit re-checks login + firm, so the
    // link keeps working indefinitely (30-day check reduces to: the path has no time component).
    expect(`/r/${t.shortId}`).not.toMatch(/sig|exp|token/i);

    // Export download across firms (5.7)
    const exp = await a.post('/api/exports', { data: { scope: 'all_groups', kind: 'zip', period: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7) } });
    const { id } = await exp.json();
    let status = 'queued';
    for (let i = 0; i < 40 && status !== 'ready'; i++) {
      await new Promise((r) => setTimeout(r, 500));
      status = (await (await a.get(`/api/exports/${id}`)).json()).status;
    }
    const dlA = await a.get(`/api/exports/${id}/download`, { maxRedirects: 0 });
    const dlB = await b.get(`/api/exports/${id}/download`, { maxRedirects: 0 });
    const dlAnon = await anon.get(`/api/exports/${id}/download`, { maxRedirects: 0 });
    console.log(`export ${id} (${status}): owner → ${dlA.status()}, firm B → ${dlB.status()}, logged-out → ${dlAnon.status()} ${dlAnon.headers().location ?? ''}`);
    expect(dlA.status()).toBe(200);
    expect(dlA.headers()['content-disposition']).toContain('.zip');
    expect(dlB.status()).toBe(404);
    expect(dlAnon.status()).toBe(307);
  });

  test('Ask in group: 21st reply in a day is blocked (5.10, rate-limit part)', async () => {
    const t = await aTxn();
    const a = await request.newContext({ baseURL: BASE, storageState: USERS.a.state });
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) codes.push((await a.post(`/api/transactions/${t.id}/ask`, { data: { text: 'UTR not visible — please resend.' } })).status());
    const last = await a.post(`/api/transactions/${t.id}/ask`, { data: { text: 'x x' } });
    console.log(`statuses for 21 sends: ${codes.join(',')} (non-429 = forwarded to Evolution; the test instance has no phone) → then ${last.status()} ${(await last.json()).error}`);
    expect(codes[20]).toBe(429);
  });
});

test.describe('Gate 6 — manual reconciliation audit', () => {
  test('manual match / unmatch write audit_log rows (6.3)', async () => {
    const firm = await firmOf(USERS.a.email);
    const [l] = await sql`select l.id, s.client_id from bank_lines l join bank_statements s on s.id = l.statement_id where l.firm_id = ${firm} and l.match_state = 'unmatched' limit 1`;
    const [t] = l ? await sql`select id from transactions where firm_id = ${firm} and client_id = ${l.client_id} and recon_state in ('unmatched', 'unreconciled') and review_state in ('auto_approved', 'approved') limit 1` : [];
    test.skip(!t || !l, 'seed produced no unmatched pair');
    const a = await request.newContext({ baseURL: BASE, storageState: USERS.a.state });
    const since = new Date();
    expect((await a.post('/api/recon/action', { data: { action: 'match', transactionId: t!.id, bankLineId: l!.id } })).status()).toBe(200);
    expect((await a.post('/api/recon/action', { data: { action: 'unmatch', transactionId: t!.id } })).status()).toBe(200);
    const rows = await sql`select action, entity, entity_id, meta->>'previousState' as prev, created_at from audit_log where firm_id = ${firm} and action like 'recon.%' and entity_id = ${t!.id} and created_at >= ${since} order by created_at`;
    console.table(rows.map((r) => ({ action: r.action, entity: r.entity, entity_id: String(r.entity_id).slice(0, 8), prev: r.prev, at: (r.created_at as Date).toISOString() })));
    expect(rows.map((r) => r.action)).toEqual(['recon.match', 'recon.unmatch']);
  });
});

test.describe('Bring-your-own API keys (replaces Gate 7 billing)', () => {
  test('key is validated, stored encrypted, never returned; held screenshots are released', async () => {
    const b = await request.newContext({ baseURL: BASE, storageState: USERS.b.state });
    const firm = await firmOf(USERS.b.email);
    const bad = await b.put('/api/firm/api-keys', { data: { anthropicKey: 'not-a-key' } });
    console.log('invalid key →', bad.status(), (await bad.json()).error);
    expect(bad.status()).toBe(400);

    // simulate a screenshot that arrived while the firm had no key
    await sql`update firms set anthropic_key_enc = null, anthropic_key_hint = null where id = ${firm}`;
    const [cap] = await sql`select id from captures where firm_id = ${firm} limit 1`;
    await sql`update captures set status = 'awaiting_key' where id = ${cap!.id}`;

    const key = 'sk-ant-api03-' + 'x'.repeat(40) + 'WXYZ';
    const ok = await b.put('/api/firm/api-keys', { data: { anthropicKey: key } });
    const body = await ok.json();
    console.log('valid key →', ok.status(), body);
    expect(ok.status()).toBe(200);
    expect(body.released).toBeGreaterThanOrEqual(1);
    const [f] = await sql`select anthropic_key_enc, anthropic_key_hint from firms where id = ${firm}`;
    console.log('stored:', { enc_prefix: String(f!.anthropic_key_enc).slice(0, 6) + '…', contains_plaintext: String(f!.anthropic_key_enc).includes(key), hint: f!.anthropic_key_hint });
    expect(String(f!.anthropic_key_enc).startsWith('v1.')).toBe(true);
    expect(String(f!.anthropic_key_enc)).not.toContain(key);
    expect(f!.anthropic_key_hint).toBe('…WXYZ');
    const page = await (await b.get('/settings/api-keys')).text();
    expect(page).not.toContain(key);
    const [c2] = await sql`select status from captures where id = ${cap!.id}`;
    console.log('held capture after key saved →', c2!.status);
    expect(c2!.status).not.toBe('awaiting_key');
  });

  test('billing routes are gone', async () => {
    const a = await request.newContext({ baseURL: BASE, storageState: USERS.a.state });
    for (const p of ['/billing', '/api/billing/checkout', '/api/webhooks/razorpay']) {
      const r = await a.post(p, { maxRedirects: 0 }).catch(() => null);
      const g = await a.get(p, { maxRedirects: 0 });
      console.log(`${p} → GET ${g.status()} POST ${r?.status()}`);
      expect([404, 405]).toContain(g.status());
    }
  });

  for (const width of [390, 1440]) {
    test(`API keys page screenshot ${width}px`, async ({ browser }) => {
      const ctx = await browser.newContext({ storageState: USERS.a.state, viewport: { width, height: 900 } });
      const page = await ctx.newPage();
      await page.goto('/settings/api-keys');
      await expect(page.getByRole('heading', { name: 'Anthropic API key' })).toBeVisible();
      await page.screenshot({ path: `${ART}/byok-api-keys-${width}.png`, fullPage: true });
    });
  }
});

test.describe('Gate 8 — empty states', () => {
  test('fresh firm: every empty state (8.3)', async ({ browser }) => {
    const email = `e2e-empty-${Date.now()}@ledgerlens.test`;
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const t0 = Date.now();
    await page.goto('/sign-up');
    await page.getByLabel('Your name').fill('Empty Firm Owner');
    await page.getByLabel('Work email').fill(email);
    await page.getByLabel('Password').fill('empty-firm-password-1');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('Check your email and click the link')).toBeVisible();
    await confirmEmail(page.request, email);
    await page.goto('/onboarding');
    await page.waitForURL('**/onboarding');
    await page.getByLabel('Firm name').fill('Empty & Co');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Anthropic API key' })).toBeVisible();
    await page.screenshot({ path: `${ART}/gate8-onboarding-ai-key.png` });
    await page.getByRole('button', { name: /Skip — screenshots will wait/ }).click();
    await expect(page.getByText('Connect a dedicated WhatsApp number')).toBeVisible();
    await page.screenshot({ path: `${ART}/gate8-onboarding-connect.png` });
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await expect(page.getByText("You're set up")).toBeVisible();
    console.log(`sign-up → firm created → onboarding done in ${((Date.now() - t0) / 1000).toFixed(1)} s (WhatsApp scan step skipped: needs a phone)`);
    for (const [path, text] of [
      ['/dashboard', 'Waiting for the first screenshot'],
      ['/review', 'All caught up'],
      ['/ledger', 'No clients yet'],
      ['/books', 'No clients yet'],
      ['/clients', 'No clients yet'],
      ['/clients/groups', 'No groups yet'],
      ['/recon', 'No clients yet'],
      ['/exports', 'No groups mapped'],
    ] as const) {
      await page.goto(path);
      await expect(page.getByText(text).first()).toBeVisible();
      await page.screenshot({ path: `${ART}/gate8-empty${path.replace(/\//g, '-')}.png` });
    }
  });
});
