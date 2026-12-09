/**
 * Client report → Cash section: the same numbers as Bookkeeping → Cash Book (real Postgres, RLS on).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, bankAccounts, captures, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { buildClientReport, insertEntry, loadCashSection, reportCaptureIds } from '@ledgerlens/server';

const DEC = { from: '2026-12-01', to: '2026-12-31' };
const at = (d: string) => new Date(`${d}T12:00:00+05:30`);
let firmId: string;
let G: Awaited<ReturnType<typeof makeGroup>>;
let bank: string;
let cash: string;

async function entry(v: { amount: number; dir: 'inflow' | 'outflow'; date: string; accountId?: string | null; payMode?: 'cash' | 'unknown'; reviewState?: 'approved' | 'rejected'; party?: string }) {
  return withFirm(firmId, async (tx) => {
    const [c] = await tx.insert(captures).values({ firmId, clientId: G.clientId, clientGroupId: G.groupId, waMessageId: `CR${randomUUID().slice(0, 12)}`, messageTs: at(v.date), status: 'extracted', kind: 'image' }).returning({ id: captures.id });
    return insertEntry(
      tx,
      { firmId, clientId: G.clientId, clientGroupId: G.groupId, captureId: c!.id, source: 'bill', amountPaise: v.amount, txnAt: at(v.date), direction: v.dir, reviewState: v.reviewState ?? 'approved', reconState: 'unreconciled', accountId: v.accountId ?? null, payMode: v.payMode ?? 'unknown', partyName: v.party ?? null },
      { captureId: c!.id, kind: 'bill' },
    );
  });
}

beforeAll(async () => {
  ({ firmId } = await makeFirm());
  G = await makeGroup(firmId, { clientName: 'Cash Report Co', name: 'CR – Accounts' });
  await withFirm(firmId, async (tx) => {
    const [b] = await tx.insert(bankAccounts).values({ firmId, clientId: G.clientId, kind: 'bank', bankName: 'SBI', accountMasked: 'XX1234', last4: '1234' }).returning();
    const [c] = await tx.update(bankAccounts).set({ openingBalancePaise: 200_000, openingDate: '2026-11-01' }).where(and(eq(bankAccounts.clientId, G.clientId), eq(bankAccounts.kind, 'cash'))).returning();
    bank = b!.id;
    cash = c!.id;
  });
  // Before the period: +₹1,000 cash in (counts toward opening); an October entry is before the opening date (ignored).
  await entry({ amount: 100_000, dir: 'inflow', date: '2026-11-20', payMode: 'cash' });
  await entry({ amount: 999_900, dir: 'inflow', date: '2026-10-15', payMode: 'cash' });
  // December: spend ₹4,000 (cash account) → below zero, then ₹5,000 cash received (pay mode cash, no account).
  await entry({ amount: 400_000, dir: 'outflow', date: '2026-12-03', accountId: cash, party: 'Murugan Hardware' });
  await entry({ amount: 500_000, dir: 'inflow', date: '2026-12-05', payMode: 'cash', party: 'Kumar' });
  // Not cash / not counted: a bank entry, and a rejected cash entry.
  await entry({ amount: 700_000, dir: 'outflow', date: '2026-12-04', accountId: bank });
  await entry({ amount: 300_000, dir: 'outflow', date: '2026-12-04', payMode: 'cash', reviewState: 'rejected' });
});
afterAll(() => closeAppDb());

describe('client report cash section', () => {
  it('opening, in, out, closing, running balance and the below-zero warning', async () => {
    const c = (await withFirm(firmId, (tx) => loadCashSection(tx, firmId, { clientId: G.clientId, ...DEC })))!;
    expect(c).toMatchObject({ openingPaise: 300_000, inPaise: 500_000, outPaise: 400_000, closingPaise: 400_000, inCount: 1, outCount: 1, negativeOn: '2026-12-03', lowestPaise: -100_000 });
    expect(c.entries.map((e) => [e.direction, e.amountPaise, e.balancePaise, e.partyName])).toEqual([
      ['out', 400_000, -100_000, 'Murugan Hardware'],
      ['in', 500_000, 400_000, 'Kumar'],
    ]);
  });

  it('is part of the client report payload, and its proofs may be opened through the link', async () => {
    const p = await withFirm(firmId, (tx) => buildClientReport(tx, firmId, { clientId: G.clientId, ...DEC }));
    expect(p.cash?.closingPaise).toBe(400_000);
    const ids = reportCaptureIds(p);
    for (const e of p.cash!.entries) expect(ids.has(e.proofs[0]!.captureId)).toBe(true);
  });
});
