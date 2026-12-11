/** "Which bank account?": the accounts a person picks for a held move between the client's own accounts. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, bankAccounts, captures, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup, makeUser } from '@ledgerlens/db/testkit';
import { randomUUID } from 'node:crypto';
import { insertEntry } from '@ledgerlens/server';
import type { FirmContext } from '../../shared/server/context';

const now = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../shared/server/context', async (orig) => ({ ...(await orig<object>()), apiFirm: async () => now.ctx }));
import { reviewTransaction } from './txn-actions';
import { POST } from './routes/api/transactions/[id]/own-move/route';

let firmId = '', ownerId = '', staffA = '', staffB = '', clientId = '', groupId = '';
let one = '', two = '', foreign = '';
const ctx = (userId: string, role: 'owner' | 'staff') =>
  ({ firmId, role, user: { id: userId, name: role, email: `${userId}@t.local` }, firm: { settings: { max_amount_paise: 10_000_000_000 } }, db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(firmId, fn, { userId }), can: () => true }) as unknown as FirmContext;
const account = async (c: string, n: string) => (await withFirm(firmId, (tx) => tx.insert(bankAccounts).values({ firmId, clientId: c, kind: 'bank', bankName: 'Canara Bank', accountMasked: `XX${n}`, last4: n }).returning()))[0]!.id;
async function held(flags = ['BANK_UNCLEAR']) {
  const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({ firmId, clientId, clientGroupId: groupId, waMessageId: `OM${randomUUID().slice(0, 12)}`, messageTs: new Date(), kind: 'text', textBody: 'x', status: 'extracted' }).returning());
  const t = await withFirm(firmId, (tx) => insertEntry(tx, {
    firmId, clientId, clientGroupId: groupId, captureId: c!.id, source: 'text', reviewState: 'needs_review', amountPaise: 100_000, txnAt: new Date('2026-11-20T06:00:00Z'), txnStatus: 'success', direction: 'outflow',
    narration: 'sent 1000 from my bank to another own bank', fieldConfidence: {}, valueSources: {}, validationFlags: flags, extractionRaw: { caption: { text: 'x', purpose: null, head: null, flags, acct: { kind: 'payment', sure: false, ownMove: true, hold: flags } } },
  } as never, null));
  return t;
}
const get = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, id))))[0]!;
const pick = (id: string, from: string, to: string, c = ctx(ownerId, 'owner')) => {
  now.ctx = c;
  return (POST as (r: Request, x: unknown) => Promise<Response>)(new Request('http://x/', { method: 'POST', body: JSON.stringify({ from, to }) }), { params: Promise.resolve({ id }) });
};

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
  ({ clientId, groupId } = await makeGroup(firmId, { clientName: 'Own Move Co' }));
  const other = await makeGroup(firmId, { clientName: 'Someone Else' });
  staffA = (await makeUser('Staff A')).id;
  staffB = (await makeUser('Staff B')).id;
  one = await account(clientId, '1111');
  two = await account(clientId, '2222');
  foreign = await account(other.clientId, '3333');
});
afterAll(() => closeAppDb());

describe('which bank account?', () => {
  it("the owner's choice settles it as a Contra of the two accounts", async () => {
    const id = await held();
    expect(await (await pick(id, one, two)).json()).toMatchObject({ posted: true });
    const t = await get(id);
    expect(t).toMatchObject({ reviewState: 'approved', accountId: one, direction: 'outflow', validationFlags: [], partyName: null });
    expect((t.extractionRaw as { caption: { acct: unknown } }).caption.acct).toMatchObject({ kind: 'contra', sure: true, contra: { from: 'bank', to: 'bank', fromId: one, toId: two } });
    expect((await pick(id, two, one)).status).toBe(409); // once
  });

  it('cash into a bank: money in on that bank, with its cash side', async () => {
    const id = await held();
    await pick(id, 'cash', two);
    const t = await get(id);
    expect(t).toMatchObject({ accountId: two, direction: 'inflow' });
    const legs = await withFirm(firmId, (tx) => tx.select().from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.transferId, t.transferId!))));
    expect(legs.map((l) => `${l.direction} ${l.payMode === 'cash'}`).sort()).toEqual(['inflow false', 'outflow true']);
  });

  it("refuses the same account twice and another client's account", async () => {
    const id = await held();
    expect((await pick(id, one, one)).status).toBe(400);
    expect((await pick(id, one, foreign)).status).toBe(400);
    expect((await get(id)).reviewState).toBe('needs_review');
  });

  it('refuses an entry that is not waiting for an account', async () => {
    expect((await pick(await held(['AMOUNT_MISSING']), one, two)).status).toBe(409);
  });

  it("another hold keeps it waiting even after the owner's choice", async () => {
    const id = await held(['BANK_UNCLEAR', 'MULTI_AMOUNT']);
    expect(await (await pick(id, one, two)).json()).toMatchObject({ posted: false });
    expect(await get(id)).toMatchObject({ reviewState: 'needs_review', validationFlags: ['MULTI_AMOUNT'] });
  });

  it('cannot be approved before the accounts are chosen, unless a person says who it was paid to', async () => {
    const id = await held();
    await expect(reviewTransaction(ctx(ownerId, 'owner'), id, { action: 'approve' })).rejects.toThrow(/which bank account/i);
    await withFirm(firmId, (tx) => tx.update(transactions).set({ partyName: 'Ravi' }).where(eq(transactions.id, id)));
    await reviewTransaction(ctx(ownerId, 'owner'), id, { action: 'approve' });
    expect((await get(id)).reviewState).toBe('approved');
  });

  it("staff's choice waits for another person, whose approval also gives a cash move its cash side", async () => {
    const id = await held();
    expect(await (await pick(id, one, 'cash', ctx(staffA, 'staff'))).json()).toMatchObject({ posted: false });
    await expect(reviewTransaction(ctx(staffA, 'staff'), id, { action: 'approve' })).rejects.toThrow(/another person must approve|maker-checker/);
    await reviewTransaction(ctx(staffB, 'staff'), id, { action: 'approve' });
    expect((await get(id)).reviewState).toBe('approved');
    expect((await get(id)).transferId).not.toBeNull();
  });
});
