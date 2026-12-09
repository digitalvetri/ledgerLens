/**
 * pnpm --filter @ledgerlens/worker seed:books
 *
 * Books & Tally sample data (§9) for the demo login (DEMO_EMAIL / DEMO_PASSWORD, same as seed:demo):
 * firm "Sharma & Associates" with Ravi Textiles (SBI + HDFC), Kovai Traders (ICICI + Axis) and Anand Hardware (HDFC),
 * 1 Oct – 30 Nov 2026, through the real pipeline. Writes the expected tally numbers to seed-books.expected.json and
 * prints one live and one snapshot client-report link for Ravi Textiles.
 * Existing demo user → set DEMO_RESET=1 to rebuild (removes only the demo user's own firm).
 */
const DEMO_EMAIL = process.env.DEMO_EMAIL ?? 'demo@ledgerlens.test';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'demo-ledger-2026';

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from '@node-rs/argon2';
import { sql } from 'drizzle-orm';
import { account, appDb, closeAppDb, createDb, eq, firms, shareLinks, system, user, withFirm } from '@ledgerlens/db';
import { createSnapshot, hashShareToken, newShareToken } from '@ledgerlens/server';
import { actualTally, seedBooksIntoFirm } from './seed-books-lib';

const here = dirname(fileURLToPath(import.meta.url));

async function main() {
  const t0 = Date.now();
  const db = appDb();
  const [existing] = await db.select().from(user).where(eq(user.email, DEMO_EMAIL));
  if (existing) {
    if (process.env.DEMO_RESET !== '1') {
      console.log(`demo user ${DEMO_EMAIL} already exists — run with DEMO_RESET=1 to rebuild the demo firm`);
      return;
    }
    const owner = createDb(process.env.DATABASE_ADMIN_URL!, { max: 1 });
    // Safety: never wipe a firm that is really in use (a connected WhatsApp number) unless explicitly forced.
    const [live] = (await owner.db.execute(sql`select count(*)::int as n from wa_connections w join memberships m on m.firm_id = w.firm_id where m.user_id = ${existing.id} and w.status = 'connected'`)) as unknown as { n: number }[];
    if ((live?.n ?? 0) > 0 && process.env.DEMO_RESET_FORCE !== '1') {
      await owner.close();
      console.log(`✗ ${DEMO_EMAIL}'s firm has a connected WhatsApp number — not deleting it.\n  Use another login (DEMO_EMAIL=books@ledgerlens.test …) or set DEMO_RESET_FORCE=1 if you really want to wipe it.`);
      process.exitCode = 1;
      return;
    }
    await owner.db.execute(sql`delete from firms where id in (select firm_id from memberships where user_id = ${existing.id})`);
    await owner.db.delete(user).where(eq(user.id, existing.id));
    await owner.close();
    console.log('previous demo firm removed');
  }
  const userId = randomUUID();
  await db.insert(user).values({ id: userId, name: 'Kavitha Sharma', email: DEMO_EMAIL, emailVerified: true });
  await db.insert(account).values({ id: randomUUID(), accountId: userId, providerId: 'credential', userId, password: await hash(DEMO_PASSWORD, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 }), createdAt: new Date(), updatedAt: new Date() });
  const firmId = await system.createFirm({ name: 'Sharma & Associates', slug: `sharma-${randomUUID().slice(0, 4)}`, userId });
  await withFirm(firmId, (tx) => tx.update(firms).set({ onboardedAt: new Date(), gstin: '33AAACS1234K1Z5' }).where(eq(firms.id, firmId)));
  console.log(`firm Sharma & Associates (${firmId})`);

  const res = await seedBooksIntoFirm(firmId, { log: (s) => console.log(s) });

  // Expected (from the plan) vs actual (from the tally engine)
  const actual = await actualTally(firmId, res.clients);
  writeFileSync(join(here, 'seed-books.expected.json'), JSON.stringify(res.expected, null, 2) + '\n');
  console.log('\nTally — expected (plan) vs actual (engine)');
  console.log('client           bank   period    lines ignored matched missing notInBank coverage   ok');
  let bad = 0;
  for (const [client, banks] of Object.entries(res.expected))
    for (const [bank, scopes] of Object.entries(banks))
      for (const [scope, e] of Object.entries(scopes)) {
        const a = actual[client]![bank]![scope]!;
        const ok = JSON.stringify(a) === JSON.stringify(e);
        if (!ok) bad++;
        console.log(
          `${client.padEnd(16)} ${bank.padEnd(6)} ${scope.padEnd(9)} ${String(a.lines).padStart(5)} ${String(a.ignored).padStart(7)} ${String(a.matched).padStart(7)} ${String(a.missingProof).padStart(7)} ${String(a.proofNotInBank).padStart(9)} ${(a.coverage * 100).toFixed(1).padStart(7)}%  ${ok ? '✓' : `✗ expected ${JSON.stringify(e)}`}`,
        );
      }

  // One live and one snapshot link for Ravi Textiles (Nov 2026, all banks)
  const ravi = res.clients.find((c) => c.name === 'Ravi Textiles')!;
  const base = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  const links = await withFirm(firmId, async (tx) => {
    const live = newShareToken();
    await tx.insert(shareLinks).values({ firmId, clientId: ravi.clientId, tokenHash: hashShareToken(live), mode: 'live', periodFrom: '2026-11-01', periodTo: '2026-11-30', accountIds: [], createdBy: userId });
    const snapTok = newShareToken();
    const snap = await createSnapshot(tx, { firmId, clientId: ravi.clientId, from: '2026-11-01', to: '2026-11-30', accountIds: [], createdBy: userId });
    await tx.insert(shareLinks).values({ firmId, clientId: ravi.clientId, tokenHash: hashShareToken(snapTok), mode: 'snapshot', snapshotId: snap.id, periodFrom: '2026-11-01', periodTo: '2026-11-30', accountIds: [], createdBy: userId });
    return { live: `${base}/c/${live}`, snapshot: `${base}/c/${snapTok}`, version: snap.version };
  });
  console.log(`\nRavi Textiles · Nov 2026 · all banks`);
  console.log(`  live link:      ${links.live}`);
  console.log(`  snapshot v${links.version}:    ${links.snapshot}`);
  console.log(`\n${bad ? `✗ ${bad} scope(s) differ from the plan` : '✓ every scope matches the plan'} · ${Math.round((Date.now() - t0) / 1000)} s`);
  console.log(`Sign in at ${base}/sign-in as ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
  if (bad) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => closeAppDb().then(() => process.exit()));
