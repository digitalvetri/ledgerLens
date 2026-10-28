/**
 * Gate 1.3 — tenant isolation at the database layer (RLS), independent of application code.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appDb, closeAppDb, withFirm } from './client';
import { clients, transactions } from './schema';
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
