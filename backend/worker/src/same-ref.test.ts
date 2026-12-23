/** A screenshot against entries made from bank statement lines: the line's UPI number says which payment it is. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bankAccounts, bankLines, bankStatements, captures, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { decideMerge, insertEntry } from '@ledgerlens/server';

let firmId = '';
let clientId = '';
const ids: Record<string, string> = {};
const at = new Date('2026-11-20T00:00:00+05:30');

beforeAll(async () => {
  ({ firmId } = await makeFirm());
  const g = await makeGroup(firmId);
  clientId = g.clientId;
  await withFirm(firmId, async (tx) => {
    const [a] = await tx.insert(bankAccounts).values({ firmId, clientId, kind: 'bank', bankName: 'City Union Bank' }).returning({ id: bankAccounts.id });
    const [s] = await tx.insert(bankStatements).values({ firmId, clientId, bankAccountId: a!.id, bankName: 'City Union Bank', fileKey: `t/${randomUUID()}`, parseStatus: 'parsed', status: 'parsed', periodStart: at, periodEnd: at }).returning({ id: bankStatements.id });
    for (const utr of ['669063389865', '669058990492']) {
      const [l] = await tx.insert(bankLines).values({ firmId, bankAccountId: a!.id, statementId: s!.id, postedAt: at, debitPaise: 5000, creditPaise: 0, narration: `UPI/DR/${utr}`, extractedUtr: utr, lineHash: randomUUID() }).returning({ id: bankLines.id });
      ids[utr] = await insertEntry(tx, { firmId, clientId, source: 'statement', amountPaise: 5000, txnAt: at, direction: 'outflow', reviewState: 'auto_approved', bankLineId: l!.id, accountId: a!.id }, null);
    }
  });
});
afterAll(() => closeAppDb());

const decide = (utr: string) =>
  withFirm(firmId, async (tx) => (await decideMerge(tx, firmId, { kind: 'screenshot', clientId, amountPaise: 5000, direction: 'outflow', txnAt: new Date('2026-11-20T12:32:00+05:30'), merchant: 'M S K G INFORMATION SYSTEMS', utr }, 'Asia/Kolkata')).decision);

it('picks the bank entry with the same UPI number among equal amounts', async () => {
  expect(await decide('669058990492')).toEqual({ action: 'promote', entryId: ids['669058990492'] });
});
it('a number on no bank entry is a new payment', async () => {
  expect(await decide('669000000001')).toEqual({ action: 'new' });
});

it('a question asked before is answered once the proof sits on its own bank line; other doubts still wait', async () => {
  const { reconcile } = await import('./processors/reconcile');
  const proof = (utr: string, flags: string[], overallConfidence = 0.95) => withFirm(firmId, async (tx) => {
    const [c] = await tx.insert(captures).values({ firmId, clientId, waMessageId: `t-${randomUUID()}`, messageTs: at, kind: 'image', imageKey: `${firmId}/t/${randomUUID()}.jpg`, mime: 'image/jpeg', status: 'extracted' }).returning({ id: captures.id });
    return insertEntry(tx, { firmId, clientId, captureId: c!.id, source: 'screenshot', amountPaise: 5000, txnAt: new Date('2026-11-20T12:32:00+05:30'), direction: 'outflow', payeeName: 'M S K G', utr, overallConfidence, reviewState: 'needs_review', validationFlags: flags }, null);
  });
  const sure = await proof('669058990492', ['POSSIBLE_SAME_PAYMENT']);
  const edited = await proof('669063389865', ['POSSIBLE_SAME_PAYMENT', 'EDIT_SUSPECTED']);
  const nowhere = await proof('669000000009', ['POSSIBLE_SAME_PAYMENT']);
  await reconcile(firmId, { clientId });
  const of = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, id))))[0]!;
  expect(await of(sure)).toMatchObject({ reviewState: 'auto_approved', validationFlags: [] });
  expect(await of(edited)).toMatchObject({ reviewState: 'needs_review', validationFlags: ['EDIT_SUSPECTED'] });
  expect(await of(nowhere)).toMatchObject({ reviewState: 'needs_review', validationFlags: ['POSSIBLE_SAME_PAYMENT'] });
});

it('the bank shows another amount for the same UPI number: the entry waits, and is free again once they agree', async () => {
  const { reconcile } = await import('./processors/reconcile');
  const mine = () => withFirm(firmId, async (tx) => (await tx.select().from(transactions).where(eq(transactions.clientId, clientId))).find((t) => t.source === 'screenshot' && t.utr === '669058990492')!);
  const t = await mine();
  await withFirm(firmId, (tx) => tx.update(transactions).set({ amountPaise: 50_000 }).where(eq(transactions.id, t.id)));
  await reconcile(firmId, { clientId });
  expect(await mine()).toMatchObject({ reviewState: 'needs_review', validationFlags: ['BANK_AMOUNT_MISMATCH'] });
  await withFirm(firmId, (tx) => tx.update(transactions).set({ amountPaise: 5000 }).where(eq(transactions.id, t.id)));
  await reconcile(firmId, { clientId });
  expect(await mine()).toMatchObject({ reviewState: 'auto_approved', validationFlags: [] });
});
