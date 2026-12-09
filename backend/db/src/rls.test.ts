/**
 * Gate 1.3 — tenant isolation at the database layer (RLS), independent of application code.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appDb, closeAppDb, withFirm } from './client';
import { bankAccounts, captures, clients, entryProofs, reportSnapshots, shareLinks, transactions } from './schema';
import { makeFirm, makeGroup } from './testkit';
import { eq, sql } from 'drizzle-orm';

let A: string;
let B: string;
let bClientId: string;

beforeAll(async () => {
  A = (await makeFirm({ name: 'Firm A' })).firmId;
  B = (await makeFirm({ name: 'Firm B' })).firmId;
  bClientId = (await makeGroup(B, { clientName: 'B-only client' })).clientId;
});
afterAll(() => closeAppDb());

describe('row-level security', () => {
  it("raw SQL with app.firm_id = A selecting B's rows returns 0 rows", async () => {
    const rows = await withFirm(A, (tx) => tx.execute(sql`select id, name from clients where firm_id = ${B}`));
    console.log(`SET LOCAL app.firm_id='${A}'; select * from clients where firm_id='${B}' → ${rows.length} rows`);
    expect(rows.length).toBe(0);
    const byId = await withFirm(A, (tx) => tx.select().from(clients).where(eq(clients.id, bClientId)));
    console.log(`select * from clients where id='${bClientId}' (B's client, as A) → ${byId.length} rows`);
    expect(byId).toHaveLength(0);
  });

  it('the same query as firm B sees the row', async () => {
    const rows = await withFirm(B, (tx) => tx.select().from(clients).where(eq(clients.id, bClientId)));
    expect(rows).toHaveLength(1);
  });

  it('no firm context → no tenant rows at all', async () => {
    const rows = await appDb().execute(sql`select count(*)::int as n from clients`);
    expect((rows[0] as { n: number }).n).toBe(0);
  });

  it("A cannot write into B (WITH CHECK)", async () => {
    const err = await withFirm(A, (tx) => tx.insert(clients).values({ firmId: B, name: 'injected' })).catch((e: Error & { cause?: Error }) => e);
    console.log('insert into B as A →', String((err as Error & { cause?: Error }).cause?.message));
    expect(String((err as Error & { cause?: Error }).cause?.message)).toMatch(/row-level security/);
  });

  it("A cannot update or delete B's rows (silently affects 0 rows)", async () => {
    const upd = await withFirm(A, (tx) => tx.update(clients).set({ name: 'hacked' }).where(eq(clients.id, bClientId)).returning());
    expect(upd).toHaveLength(0);
    const del = await withFirm(A, (tx) => tx.delete(transactions).where(eq(transactions.firmId, B)).returning());
    expect(del).toHaveLength(0);
  });

  it('the app role has no BYPASSRLS and does not own the tables', async () => {
    const [r] = (await appDb().execute(sql`select rolbypassrls, rolsuper from pg_roles where rolname = current_user`)) as unknown as { rolbypassrls: boolean; rolsuper: boolean }[];
    const [o] = (await appDb().execute(sql`select tableowner from pg_tables where tablename = 'clients'`)) as unknown as { tableowner: string }[];
    console.log('current_user role:', r, 'clients owner:', o?.tableowner);
    expect(r).toEqual({ rolbypassrls: false, rolsuper: false });
    expect(o!.tableowner).not.toBe('ll_app');
  });

  it('withFirm rejects a malformed firm id (no SQL injection via setting)', async () => {
    await expect(withFirm("x' or 1=1 --", async () => 1)).rejects.toThrow(/invalid firm id/);
  });
});

describe('row-level security — Books & Tally tables (0007)', () => {
  let bCash: string;
  let bLink: string;
  let bSnap: string;
  let bProof: string;
  beforeAll(async () => {
    const g = await makeGroup(B, { clientName: 'B books client' });
    await withFirm(B, async (tx) => {
      const [cash] = await tx.select().from(bankAccounts).where(eq(bankAccounts.clientId, g.clientId));
      bCash = cash!.id;
      const [cap] = await tx.insert(captures).values({ firmId: B, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `rls-${Date.now()}`, messageTs: new Date(), status: 'extracted' }).returning();
      const [t] = await tx.insert(transactions).values({ firmId: B, clientId: g.clientId, clientGroupId: g.groupId, captureId: cap!.id, shortId: `r${Date.now().toString(36).slice(-7)}`, amountPaise: 4000, reviewState: 'approved' }).returning();
      const [p] = await tx.insert(entryProofs).values({ firmId: B, transactionId: t!.id, captureId: cap!.id, kind: 'screenshot', isPrimary: true }).returning();
      bProof = p!.id;
      const [snap] = await tx.insert(reportSnapshots).values({ firmId: B, clientId: g.clientId, periodFrom: '2026-11-01', periodTo: '2026-11-30', version: 1, payload: {} }).returning();
      bSnap = snap!.id;
      const [l] = await tx.insert(shareLinks).values({ firmId: B, clientId: g.clientId, tokenHash: `h-${Date.now()}`, mode: 'snapshot', snapshotId: snap!.id }).returning();
      bLink = l!.id;
    });
  });

  it('a new client gets exactly one Cash account automatically (trigger)', async () => {
    const rows = await withFirm(B, (tx) => tx.select().from(bankAccounts).where(eq(bankAccounts.id, bCash)));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe('cash');
  });

  it("firm A cannot read B's bank_accounts, entry_proofs, share_links or report_snapshots", async () => {
    const seen = await withFirm(A, async (tx) => ({
      accounts: (await tx.select().from(bankAccounts).where(eq(bankAccounts.id, bCash))).length,
      proofs: (await tx.select().from(entryProofs).where(eq(entryProofs.id, bProof))).length,
      links: (await tx.select().from(shareLinks).where(eq(shareLinks.id, bLink))).length,
      snaps: (await tx.select().from(reportSnapshots).where(eq(reportSnapshots.id, bSnap))).length,
    }));
    console.log('as firm A, B rows visible →', seen);
    expect(seen).toEqual({ accounts: 0, proofs: 0, links: 0, snaps: 0 });
  });

  it('firm A cannot insert into B (WITH CHECK) on the new tables', async () => {
    const err = await withFirm(A, (tx) => tx.insert(bankAccounts).values({ firmId: B, clientId: bClientId, kind: 'bank', bankName: 'X' })).catch((e: Error & { cause?: Error }) => e);
    expect(String((err as Error & { cause?: Error }).cause?.message)).toMatch(/row-level security/);
  });

  it('snapshots are append-only for the app role', async () => {
    const err = await withFirm(B, (tx) => tx.update(reportSnapshots).set({ version: 9 }).where(eq(reportSnapshots.id, bSnap))).catch((e: Error & { cause?: Error }) => e);
    expect(String((err as Error & { cause?: Error }).cause?.message)).toMatch(/permission denied/);
  });

  it('CHECK constraints reject bad money rows', async () => {
    const err = await withFirm(B, (tx) => tx.update(transactions).set({ amountPaise: -1 }).where(eq(transactions.firmId, B))).catch((e: Error & { cause?: Error }) => e);
    expect(String((err as Error & { cause?: Error }).cause?.message)).toMatch(/txn_amount_nonneg/);
  });

  it('share-link lookup function only returns ids', async () => {
    const rows = await appDb().execute(sql`select * from ll_share_link_lookup('nope')`);
    expect(rows.length).toBe(0);
  });
});
