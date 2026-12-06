/**
 * Bank lines with no proof become Ledger entries (Books writes them by narration rules or to Suspense); when a proof
 * arrives for the line, the statement entry steps aside and the proof's entry carries it — never two entries.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { and, bankAccounts, bankLines, bankStatements, captures, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { reconcile } from './processors/reconcile';

afterAll(() => closeAppDb());
const D = (d: number, h = 10) => new Date(Date.UTC(2026, 10, d, h - 5, 30));

describe('bank lines into the Ledger', () => {
  it('unmatched lines get one entry each; a later proof replaces it, not adds to it', async () => {
    const { firmId } = await makeFirm();
    const g = await makeGroup(firmId);
    const [acct] = await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, bankName: 'HDFC Bank', last4: '4321' }).returning());
    const lines = [
      { n: 'UPI/DR/512300000001/KUMAR YARNS/HDFC', amt: 125000, d: 3 }, // has a screenshot
      { n: 'TO ONL UPI/DR/512300000002/XYZ ENTERPRISES/SBIN', amt: 450000, d: 5 }, // no proof → Suspense
      { n: 'SMS CHARGES QTR', amt: 1770, d: 30, ignored: 'sms_charge' }, // auto-ignored charge → still in Books
      { n: 'TRF TO OWN A/C 9876', amt: 1000000, d: 12, ignored: 'own_transfer' }, // left out
    ];
    await withFirm(firmId, async (tx) => {
      const [c] = await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `S${randomUUID().slice(0, 6)}`, messageTs: D(3, 12), status: 'extracted' }).returning();
      await tx.insert(transactions).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, shortId: randomUUID().slice(0, 8), amountPaise: 125000, txnAt: D(3), utr: '512300000001', direction: 'outflow', txnStatus: 'success', reviewState: 'auto_approved', source: 'screenshot' });
      const [s] = await tx.insert(bankStatements).values({ firmId, clientId: g.clientId, bankName: 'HDFC Bank', fileKey: 'x', periodStart: D(1), periodEnd: D(30), bankAccountId: acct!.id }).returning();
      await tx.insert(bankLines).values(lines.map((l, i) => ({
        firmId, statementId: s!.id, bankAccountId: acct!.id, postedAt: D(l.d, 0), narration: l.n, debitPaise: l.amt, lineHash: `se-${i}-${s!.id}`,
        extractedUtr: l.n.match(/\d{12}/)?.[0] ?? null, ...(l.ignored ? { matchState: 'ignored' as const, ignoreReason: l.ignored } : {}),
      })));
    });
    const live = () => withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.clientId, g.clientId), eq(transactions.source, 'statement'), eq(transactions.reviewState, 'auto_approved'))));

    expect(await reconcile(firmId, { clientId: g.clientId })).toMatchObject({ matchedUtr: 1, lineEntriesCreated: 2, lineEntriesReplaced: 0 });
    const first = await live();
    expect(first.map((t) => [t.amountPaise, t.direction, t.accountId, t.narration]).sort()).toEqual([
      [1770, 'outflow', acct!.id, 'SMS charges: SMS CHARGES QTR'],
      [450000, 'outflow', acct!.id, 'TO ONL UPI/DR/512300000002/XYZ ENTERPRISES/SBIN'],
    ]);
    // Running it again adds nothing.
    expect(await reconcile(firmId, { clientId: g.clientId })).toMatchObject({ lineEntriesCreated: 0, lineEntriesReplaced: 0 });

    // The client now sends the screenshot for the ₹4,500 line: it is matched, and the statement entry steps aside.
    await withFirm(firmId, async (tx) => {
      const [c] = await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `S${randomUUID().slice(0, 6)}`, messageTs: D(6, 12), status: 'extracted' }).returning();
      await tx.insert(transactions).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, shortId: randomUUID().slice(0, 8), amountPaise: 450000, txnAt: D(5), utr: '512300000002', direction: 'outflow', txnStatus: 'success', reviewState: 'auto_approved', source: 'screenshot' });
    });
    expect(await reconcile(firmId, { clientId: g.clientId })).toMatchObject({ matchedUtr: 2, lineEntriesCreated: 0, lineEntriesReplaced: 1 });
    expect((await live()).map((t) => t.amountPaise)).toEqual([1770]);
    const onLine = await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.clientId, g.clientId), eq(transactions.amountPaise, 450000))));
    expect(onLine.map((t) => [t.source, t.reviewState]).sort()).toEqual([['screenshot', 'auto_approved'], ['statement', 'rejected']]);
  });

  it('a bank payment matched to a WhatsApp purchase bill still gets its payment entry, settling that supplier', async () => {
    const { firmId } = await makeFirm();
    const g = await makeGroup(firmId);
    const [acct] = await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: g.clientId, bankName: 'HDFC Bank', last4: '1111' }).returning());
    await withFirm(firmId, async (tx) => {
      const [c] = await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `B${randomUUID().slice(0, 6)}`, messageTs: D(8, 12), status: 'extracted' }).returning();
      await tx.insert(transactions).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, shortId: randomUUID().slice(0, 8), amountPaise: 731600, txnAt: D(8), direction: 'outflow', txnStatus: 'success', reviewState: 'auto_approved', source: 'bill', billKind: 'purchase', billNo: 'SM/88', partyName: 'Sri Murugan Hardware' });
      const [s] = await tx.insert(bankStatements).values({ firmId, clientId: g.clientId, bankName: 'HDFC Bank', fileKey: 'x', periodStart: D(1), periodEnd: D(30), bankAccountId: acct!.id }).returning();
      await tx.insert(bankLines).values({ firmId, statementId: s!.id, bankAccountId: acct!.id, postedAt: D(8, 0), narration: 'NEFT DR SRI MURUGAN', debitPaise: 731600, lineHash: `inv-${s!.id}` });
    });
    expect(await reconcile(firmId, { clientId: g.clientId })).toMatchObject({ matchedAmountDate: 1, lineEntriesCreated: 1 });
    const [pay] = await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.clientId, g.clientId), eq(transactions.source, 'statement'))));
    expect(pay).toMatchObject({ amountPaise: 731600, direction: 'outflow', partyName: 'Sri Murugan Hardware', accountId: acct!.id, reviewState: 'auto_approved' });
  });
});
