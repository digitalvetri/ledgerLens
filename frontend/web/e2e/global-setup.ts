import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { request } from '@playwright/test';
import postgres from 'postgres';
import { ART, ROOT, USERS } from './env';

function seed(email: string, password: string, captures: number) {
  execFileSync('pnpm', ['--filter', '@ledgerlens/worker', 'exec', 'tsx', `--env-file=${ROOT}.env`, 'scripts/seed-demo.ts'], {
    cwd: ROOT,
    env: { ...process.env, DEMO_EMAIL: email, DEMO_PASSWORD: password, DEMO_RESET: '1', DEMO_RESET_FORCE: '1', DEMO_CAPTURES: String(captures), EXTRACTOR: 'mock', LOG_LEVEL: 'warn' },
    stdio: 'pipe',
  });
}

export default async function globalSetup() {
  mkdirSync(ART, { recursive: true });
  // Reuse a recent seed + sessions (sign-in is rate-limited to 5/min); E2E_FRESH=1 forces a rebuild.
  const fresh = Object.values(USERS).every((u) => existsSync(u.state) && Date.now() - statSync(u.state).mtimeMs < 30 * 60_000);
  if (fresh && !process.env.E2E_FRESH) return;
  seed(USERS.a.email, USERS.a.password, 40);
  seed(USERS.b.email, USERS.b.password, 3);
  seed(USERS.bulk.email, USERS.bulk.password, 0);
  seed(USERS.admin.email, USERS.admin.password, 0);
  // Books & Tally sample data (§9) — a test-only login, so DEMO_RESET_FORCE is safe here.
  execFileSync('pnpm', ['--filter', '@ledgerlens/worker', 'exec', 'tsx', `--env-file=${ROOT}.env`, 'scripts/seed-books.ts'], {
    cwd: ROOT,
    env: { ...process.env, DEMO_EMAIL: USERS.books.email, DEMO_PASSWORD: USERS.books.password, DEMO_RESET: '1', DEMO_RESET_FORCE: '1', LOG_LEVEL: 'warn' },
    stdio: 'pipe',
  });

  // 20,000 ledger rows for the Gate 4.4 performance test (bulk insert as the owner role).
  const sql = postgres(process.env.DATABASE_ADMIN_URL!, { max: 1, onnotice: () => {} });
  const [f] = await sql`select m.firm_id, g.id as group_id, g.client_id from memberships m join "user" u on u.id = m.user_id
    join client_groups g on g.firm_id = m.firm_id where u.email = ${USERS.bulk.email} limit 1`;
  await sql`insert into captures (firm_id, client_id, client_group_id, wa_message_id, sender_name, message_ts, status)
    select ${f!.firm_id}, ${f!.client_id}, ${f!.group_id}, 'BULK' || i, 'Bulk', now() - ((i % 25) || ' days')::interval - ((i % 600) || ' minutes')::interval, 'extracted'
    from generate_series(1, 20000) i`;
  await sql`insert into transactions (firm_id, client_id, client_group_id, capture_id, short_id, amount_paise, txn_at, utr, provider, txn_status,
      payee_name, direction, review_state, field_confidence, overall_confidence)
    select c.firm_id, c.client_id, c.client_group_id, c.id, substr(md5(c.id::text), 1, 8), 10000 + (row_number() over ()) * 7 % 2500000,
      c.message_ts, '34' || lpad((row_number() over ())::text, 10, '0'), 'gpay', 'success', 'Payee ' || (row_number() over ()) % 97,
      'outflow', case when (row_number() over ()) % 50 = 0 then 'needs_review'::review_state else 'auto_approved'::review_state end, '{}'::jsonb, 0.97
    from captures c where c.firm_id = ${f!.firm_id} and c.wa_message_id like 'BULK%'`;
  // Deterministic review queue for firm A (Gate 4): 14 extra needs_review rows with a low-confidence flag.
  await sql`update transactions set review_state = 'needs_review', validation_flags = '{LOW_CONF_FIELD}', field_confidence = field_confidence || '{"amount":0.8}'
    where id in (select t.id from transactions t join memberships m on m.firm_id = t.firm_id join "user" u on u.id = m.user_id
      where u.email = ${USERS.a.email} and t.review_state = 'auto_approved' order by t.created_at limit 14)`;
  // Platform admin for the user-management tests.
  await sql`update "user" set role = 'admin' where email = ${USERS.admin.email}`;
  await sql.end();

  for (const u of Object.values(USERS)) {
    const ctx = await request.newContext({ baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000' });
    const r = await ctx.post('/api/auth/sign-in/email', { data: { email: u.email, password: u.password } });
    if (!r.ok()) throw new Error(`sign-in failed for ${u.email}: ${r.status()} ${await r.text()}`);
    await ctx.storageState({ path: u.state });
    await ctx.dispose();
  }
}
