/** Maker-checker: the person who typed or changed an entry's money facts is not the one who approves it (owner excepted). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup, makeUser } from '@ledgerlens/db/testkit';
import { addManualEntry } from '../../bookkeeping/server/books';
import { editTransaction, reviewTransaction } from '../../ledger/server/txn-actions';
import type { FirmContext } from '../../shared/server/context';

let firmId: string;
let ownerId: string;
let staffA: string;
let staffB: string;
let clientId: string;
const ctx = (userId: string, role: 'owner' | 'staff') =>
  ({
    firmId, role, user: { id: userId, name: role, email: `${userId}@t.local` },
    firm: { settings: { max_amount_paise: 10_000_000_000 } },
    db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(firmId, fn, { userId }),
    can: () => true,
  }) as unknown as FirmContext;
const stateOf = (id: string) => withFirm(firmId, async (tx) => (await tx.select({ r: transactions.reviewState }).from(transactions).where(eq(transactions.id, id)))[0]!.r);

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Maker Checker Co' }));
  staffA = (await makeUser('Staff A')).id;
  staffB = (await makeUser('Staff B')).id;
});
afterAll(() => closeAppDb());

describe('maker-checker', () => {
  it("staff's typed entry waits for review, its maker cannot approve it, another person can", async () => {
    const { id } = await withFirm(firmId, (tx) => addManualEntry(tx, firmId, staffA, { clientId, date: '2026-11-21', amountPaise: 45_000, direction: 'out', partyName: 'Tea Shop' } as never, { selfApprove: false }));
    expect(await stateOf(id)).toBe('needs_review');
    await expect(reviewTransaction(ctx(staffA, 'staff'), id, { action: 'approve' })).rejects.toThrow(/another person must approve/);
    await reviewTransaction(ctx(staffB, 'staff'), id, { action: 'approve' });
    expect(await stateOf(id)).toBe('approved');
  });

  it('a staff member who changes the amount cannot approve; the owner can', async () => {
    const { id } = await withFirm(firmId, (tx) => addManualEntry(tx, firmId, ownerId, { clientId, date: '2026-11-22', amountPaise: 10_000, direction: 'out', partyName: 'Stationery' } as never));
    await reviewTransaction(ctx(ownerId, 'owner'), id, { action: 'reopen' });
    await editTransaction(ctx(staffB, 'staff'), id, { amountPaise: 12_000 });
    await expect(reviewTransaction(ctx(staffB, 'staff'), id, { action: 'approve' })).rejects.toThrow(/maker-checker/);
    await reviewTransaction(ctx(ownerId, 'owner'), id, { action: 'approve' });
    expect(await stateOf(id)).toBe('approved');
  });
});
