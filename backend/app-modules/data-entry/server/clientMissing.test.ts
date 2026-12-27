/** "What is missing" API on a real database: whose client it is, what is listed, and which lines a message is about. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bankLines, bankStatements, clients, closeAppDb, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm } from '@ledgerlens/db/testkit';

const state = vi.hoisted(() => ({ firmId: '', userId: '', sent: [] as { text: string; meta: { txIds: string[] } }[] }));
vi.mock('../../shared/server/context', async (original) => ({
  ...(await original<typeof import('../../shared/server/context')>()),
  apiFirm: async () => ({ firmId: state.firmId, user: { id: state.userId, name: 'Asha' }, db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(state.firmId, fn, { userId: state.userId }) }),
}));
vi.mock('../../whatsapp/server/wa-send', () => ({ sendToClientGroup: async (_c: unknown, p: (typeof state.sent)[number]) => { state.sent.push(p); return { messageId: 'm', groupId: 'g' }; } }));

const { GET, POST } = await import('./routes/api/clients/[id]/missing/route');
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (id: string) => GET(new Request('http://test/'), at(id));
let mine: string, theirs: string, waiting: string, paidBill: string;

beforeAll(async () => {
  const add = (firmId: string, name: string) => withFirm(firmId, async (tx) => (await tx.insert(clients).values({ firmId, name }).returning({ id: clients.id }))[0]!.id);
  const other = await makeFirm({ name: 'Other firm' });
  theirs = await add(other.firmId, 'Their client');
  const f = await makeFirm({ name: 'Missing test' });
  state.firmId = f.firmId; state.userId = f.ownerId;
  mine = await add(f.firmId, 'Lotus Interiors');
  const tx1 = (v: Partial<typeof transactions.$inferInsert>) => withFirm(f.firmId, async (tx) => (await tx.insert(transactions).values({ firmId: f.firmId, clientId: mine, shortId: Math.random().toString(36).slice(2, 10), reviewState: 'approved', txnAt: new Date('2026-10-05T06:00:00Z'), direction: 'outflow', ...v } as typeof transactions.$inferInsert).returning({ id: transactions.id }))[0]!.id);
  waiting = await tx1({ source: 'statement', amountPaise: 500000, narration: 'NEFT DR-SBIN0012345-MERIDIAN BOARDS LLP-NETBANK, MUM-HDFCH00000000001-BILL PAYMENT' });
  // A bill already paid: the bill and its bank line are one payment.
  const lineId = await withFirm(f.firmId, async (tx) => {
    const [s] = await tx.insert(bankStatements).values({ firmId: f.firmId, clientId: mine, bankName: 'HDFC Bank', fileKey: 't/missing', parseStatus: 'parsed' } as never).returning();
    return (await tx.insert(bankLines).values({ firmId: f.firmId, statementId: s!.id, postedAt: new Date('2026-10-02T06:30:00Z'), narration: 'TRF 1', debitPaise: 70000, creditPaise: 0, lineHash: 'missing-1' } as never).returning())[0]!.id;
  });
  await tx1({ source: 'statement', amountPaise: 70000, narration: 'TRF 1', bankLineId: lineId, category: 'Purchases' });
  await tx1({ source: 'manual', billKind: 'purchase', amountPaise: 70000, partyName: 'Meridian Boards LLP', bankLineId: lineId });
  paidBill = await tx1({ source: 'manual', billKind: 'purchase', amountPaise: 200000, partyName: 'Meridian Boards LLP' });
});
afterAll(closeAppDb);

describe('What is missing', () => {
  it('lists the supplier paid more than the bills held', async () => {
    const r = await get(mine);
    expect(r.status).toBe(200);
    const { missing } = await r.json();
    expect(missing).toMatchObject({ count: 1, outPaise: 500000, suppliers: [{ party: 'Meridian Boards LLP', moneyPaise: 570000, billPaise: 270000, shortPaise: 300000 }] });
  });
  it('another firm’s client, or no client, is not found', async () => {
    expect((await get(theirs)).status).toBe(404);
    expect((await get('nope')).status).toBe(404);
    expect((await POST(new Request('http://test/', { method: 'POST', body: JSON.stringify({ text: 'Hi', txIds: [] }) }), at(theirs))).status).toBe(404);
    expect(state.sent).toHaveLength(0);
  });
  it('sends the text once and keeps only this client’s waiting lines as asked', async () => {
    const r = await POST(new Request('http://test/', { method: 'POST', body: JSON.stringify({ text: 'Please send the bill', txIds: [waiting, paidBill] }) }), at(mine));
    expect(await r.json()).toMatchObject({ asked: 1 });
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]).toMatchObject({ text: 'Please send the bill', meta: { txIds: [waiting] } });
  });
});
