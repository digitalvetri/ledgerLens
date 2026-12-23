/** Gate 6.2 — seeded scenario: expected vs actual bucket counts after the 3-pass matcher, against the real DB. */
import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { bankLines, bankStatements, captures, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { reconcile } from './processors/reconcile';

afterAll(() => closeAppDb());

const D = (d: number, h = 10) => new Date(Date.UTC(2026, 9, d, h - 5, 30));

describe('reconciliation scenario', () => {
  it('buckets match the expected counts', async () => {
    const { firmId } = await makeFirm();
    const g = await makeGroup(firmId);
    const txns = [
      // 4 × exact UTR (one of them: UTR only in ref_no column)
      { utr: '330100000001', amt: 125000, d: 2 },
      { utr: '330100000002', amt: 320000, d: 3 },
      { utr: '330100000003', amt: 85000, d: 5 },
      { utr: '330100000004', amt: 990000, d: 6 },
      // 2 × amount + date (no UTR in bank narration), within 1 day, unique candidate
      { utr: '330100000005', amt: 456700, d: 9 },
      { utr: null, amt: 77700, d: 11 },
      // 1 × ambiguous amount+date (two identical bank lines) → not auto-matched → "not in bank"
      { utr: null, amt: 50000, d: 14 },
      // 2 × screenshot not in bank
      { utr: '330100000008', amt: 1800000, d: 16 },
      { utr: '330100000009', amt: 64000, d: 20 },
    ];
    const lines = [
      { n: 'UPI-KUMAR YARNS-kumar@okicici-ICIC0000001-330100000001-INV', ref: null, amt: 125000, d: 2 },
      { n: 'UPI/DR/330100000002/SRI RAM/HDFC/sriram@okhdfc', ref: null, amt: 320000, d: 3 },
      { n: 'UPI/330100000003/inv/anand@ybl/Axis', ref: null, amt: 85000, d: 5 },
      { n: 'MOBILE BANKING TRANSFER', ref: '330100000004', amt: 990000, d: 6 },
      { n: 'IMPS-VELAN PACKAGING', ref: null, amt: 456700, d: 10 },
      { n: 'NEFT-LAKSHMI TRANSPORT', ref: null, amt: 77700, d: 11 },
      { n: 'CASH WDL ATM', ref: null, amt: 50000, d: 14 },
      { n: 'CASH WDL ATM', ref: null, amt: 50000, d: 14 },
      // 3 × bank entries without screenshot (the 2 ambiguous ATM lines are also left over → 5 total)
      { n: 'NEFT DR-KAVERI LOGISTICS', ref: null, amt: 2750000, d: 18 },
      { n: 'UPI-SHREE GANESH-ganesh@ybl-YESB0000001-331298765432-X', ref: null, amt: 450000, d: 21 },
      { n: 'CHQ PAID 004512', ref: '004512', amt: 120000, d: 25 },
    ];
    const { extractUtrFromNarration } = await import('@ledgerlens/core');
    await withFirm(firmId, async (tx) => {
      for (const [i, t] of txns.entries()) {
        const [c] = await tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `R${i}${randomUUID().slice(0, 6)}`, messageTs: D(t.d, 12), status: 'extracted' }).returning();
        await tx.insert(transactions).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, captureId: c!.id, shortId: randomUUID().slice(0, 8), amountPaise: t.amt, txnAt: D(t.d), utr: t.utr, direction: 'outflow', txnStatus: 'success', reviewState: 'auto_approved' });
      }
      const [s] = await tx.insert(bankStatements).values({ firmId, clientId: g.clientId, bankName: 'Test', fileKey: 'x', periodStart: D(1), periodEnd: D(31) }).returning();
      await tx.insert(bankLines).values(lines.map((l, i) => ({ firmId, statementId: s!.id, postedAt: D(l.d, 0), narration: l.n, refNo: l.ref, extractedUtr: extractUtrFromNarration(l.n), debitPaise: l.amt, lineHash: `t-${i}-${s!.id}` })));
    });
    const actual = await reconcile(firmId, { clientId: g.clientId });
    const expected = { matchedUtr: 4, matchedAmountDate: 2, screenshotNotInBank: 3, bankWithoutScreenshot: 5, manual: 0, lineEntriesCreated: 0, lineEntriesReplaced: 0, samePaymentSettled: 0, amountsChecked: 0, };
    console.table(Object.keys(expected).map((k) => ({ bucket: k, expected: expected[k as keyof typeof expected], actual: (actual as Record<string, number>)[k] })));
    expect(actual).toEqual(expected);
    const states = await withFirm(firmId, (tx) => tx.select({ s: transactions.reconState, c: transactions.reconConfidence }).from(transactions).where(eq(transactions.firmId, firmId)));
    expect(states.filter((x) => x.c === 'medium')).toHaveLength(2);
  });
});
