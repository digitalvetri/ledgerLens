/**
 * Statements and Tally must agree after a review decision: rejecting (or marking duplicate) an entry that was matched
 * to a bank line frees that line, so Statements no longer shows "Matched" while Tally shows "Missing proof".
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, bankAccounts, bankLines, bankStatements, captures, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { insertEntry, loadTallyReport } from '@ledgerlens/server';
import { reviewTransaction } from '../../ledger/server/txn-actions';
import type { FirmContext } from '../../shared/server/context';

const NOV = { from: '2026-11-01', to: '2026-11-30' };
const at = (d: string) => new Date(`${d}T12:00:00+05:30`);
let firmId: string;
let ownerId: string;
let G: Awaited<ReturnType<typeof makeGroup>>;
let bank: string;
let statementId: string;

const ctx = () =>
  ({
    firmId,
    user: { id: ownerId, name: 'Owner', email: 'o@test.local' },
    role: 'owner',
    firm: { settings: { max_amount_paise: 10_000_000_000 } },
    db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(firmId, fn, { userId: ownerId }),
    can: () => true,
  }) as unknown as FirmContext;

/** One approved screenshot entry matched to one bank line on `date`. */
async function matchedPair(date: string, amount: number) {
  return withFirm(firmId, async (tx) => {
    const [cap] = await tx
      .insert(captures)
      .values({ firmId, clientId: G.clientId, clientGroupId: G.groupId, waMessageId: `RV${randomUUID().slice(0, 12)}`, messageTs: at(date), status: 'extracted', kind: 'image' })
      .returning({ id: captures.id });
    const entryId = await insertEntry(
      tx,
      { firmId, clientId: G.clientId, clientGroupId: G.groupId, captureId: cap!.id, source: 'screenshot', amountPaise: amount, txnAt: at(date), direction: 'outflow', reviewState: 'approved', reconState: 'matched', accountId: bank, payMode: 'upi' },
      { captureId: cap!.id, kind: 'screenshot' },
    );
    const [line] = await tx
      .insert(bankLines)
      .values({ firmId, statementId, bankAccountId: bank, postedAt: at(date), narration: `UPI ${date}`, debitPaise: amount, creditPaise: 0, lineHash: randomUUID(), matchState: 'matched', transactionId: entryId })
      .returning({ id: bankLines.id });
    await tx.update(transactions).set({ bankLineId: line!.id }).where(eq(transactions.id, entryId));
    return { entryId, lineId: line!.id };
  });
}

const lineState = (id: string) => withFirm(firmId, async (tx) => (await tx.select({ s: bankLines.matchState, t: bankLines.transactionId }).from(bankLines).where(eq(bankLines.id, id)))[0]!);
const entryState = (id: string) => withFirm(firmId, async (tx) => (await tx.select({ r: transactions.reconState, l: transactions.bankLineId }).from(transactions).where(eq(transactions.id, id)))[0]!);
const tally = () => withFirm(firmId, async (tx) => (await loadTallyReport(tx, firmId, { clientId: G.clientId, ...NOV })).report);

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
  G = await makeGroup(firmId, { clientName: 'Review Release Co', name: 'RR – Accounts' });
  await withFirm(firmId, async (tx) => {
    const [a] = await tx.insert(bankAccounts).values({ firmId, clientId: G.clientId, kind: 'bank', bankName: 'City Union Bank', accountMasked: 'XX1234', last4: '1234' }).returning();
    bank = a!.id;
    const [s] = await tx
      .insert(bankStatements)
      .values({ firmId, clientId: G.clientId, bankAccountId: bank, fileKey: `t/${randomUUID()}.csv`, bankName: 'City Union Bank', parseStatus: 'parsed', periodStart: at('2026-11-01'), periodEnd: at('2026-11-30') })
      .returning();
    statementId = s!.id;
  });
});
afterAll(() => closeAppDb());

describe('review decisions keep Statements and Tally in step', () => {
  it('reject frees the matched bank line (Statements → Missing proof, same as Tally)', async () => {
    const p = await matchedPair('2026-11-07', 75_000);
    expect((await tally()).buckets.matched.map((m) => m.line.id)).toContain(p.lineId);

    await reviewTransaction(ctx(), p.entryId, { action: 'reject' });

    expect(await lineState(p.lineId)).toEqual({ s: 'unmatched', t: null });
    expect(await entryState(p.entryId)).toEqual({ r: 'unreconciled', l: null });
    const r = await tally();
    expect(r.buckets.missingProof.map((l) => l.id)).toContain(p.lineId);
    expect(r.buckets.matched.map((m) => m.line.id)).not.toContain(p.lineId);
  });

  it('duplicate frees the line too', async () => {
    const p = await matchedPair('2026-11-09', 12_300);
    await reviewTransaction(ctx(), p.entryId, { action: 'duplicate' });
    expect((await lineState(p.lineId)).s).toBe('unmatched');
  });

  it('approve keeps an existing match', async () => {
    const p = await matchedPair('2026-11-11', 4_500);
    await reviewTransaction(ctx(), p.entryId, { action: 'approve' });
    expect(await lineState(p.lineId)).toEqual({ s: 'matched', t: p.entryId });
  });

  it('every matched line in Statements is matched in Tally', async () => {
    const r = await tally();
    const matched = await withFirm(firmId, (tx) =>
      tx.select({ id: bankLines.id }).from(bankLines).where(and(eq(bankLines.firmId, firmId), eq(bankLines.statementId, statementId), eq(bankLines.matchState, 'matched'))),
    );
    expect(new Set(r.buckets.matched.map((m) => m.line.id))).toEqual(new Set(matched.map((m) => m.id)));
  });
});
