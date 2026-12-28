/**
 * A business that told one opening balance ("opening balance of 2000 in HDFC"): every later message that names no bank
 * and no cash is paid from (or received in) that bank. A named bank, cash, credit, or two such banks: as before.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { bankAccounts, captures, closeAppDb, eq, firms, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { parseTextCapture } from './processors/parse-text';

type Who = { firmId: string; clientId: string };
let at = Date.UTC(2026, 11, 28, 4, 0);
async function business(kind: 'user' | null = 'user'): Promise<Who> {
  const f = await makeFirm();
  const g = await makeGroup(f.firmId);
  if (kind) await withFirm(f.firmId, (tx) => tx.update(firms).set({ kind }).where(eq(firms.id, f.firmId)));
  return { firmId: f.firmId, clientId: g.clientId };
}
async function send(w: Who, text: string) {
  const [c] = await withFirm(w.firmId, (tx) => tx.insert(captures).values({ firmId: w.firmId, clientId: w.clientId, waMessageId: `T${randomUUID().slice(0, 12)}`, messageTs: new Date((at += 60_000)), kind: 'text', textBody: text, status: 'queued' }).returning());
  await parseTextCapture(w.firmId, c!.id);
  const [t] = await withFirm(w.firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, c!.id)));
  return t;
}
const bank = async (w: Who, name: string) => (await withFirm(w.firmId, (tx) => tx.select().from(bankAccounts).where(eq(bankAccounts.clientId, w.clientId)))).find((a) => a.bankName === name)!;
const from = (t: Awaited<ReturnType<typeof send>>) => t && { account: t.accountId, kind: t.billKind, state: t.reviewState, way: t.direction };

afterAll(async () => { await closeAppDb(); });

describe.each([['User login', 'user'], ['Company login', null]] as const)('%s', (_n, kind) => {
  it('messages that name no bank go under the bank whose opening was told', async () => {
    const w = await business(kind);
    await send(w, 'opening balance of 2000 in HDFC');
    const hdfc = (await bank(w, 'HDFC')).id;
    for (const m of ['tea 20', 'travel 250', '300 petrol full tank', 'purchase of 1000', '20000 for purchase of material', 'purchased from ram traders 1100'])
      expect(from(await send(w, m)), m).toEqual({ account: hdfc, kind: null, state: 'auto_approved', way: 'outflow' });
    expect(from(await send(w, 'received 700 from Kumar'))).toMatchObject({ account: hdfc, way: 'inflow' });
    expect((await send(w, 'paid ravi 1000'))!.accountId).toBe(hdfc);
  });

  it('cash, another bank and credit are not that bank', async () => {
    const w = await business(kind);
    await send(w, 'opening balance of 2000 in HDFC');
    const hdfc = (await bank(w, 'HDFC')).id;
    expect((await send(w, 'tea 20 cash'))!.accountId).toBe((await bank(w, 'Cash')).id);
    expect((await send(w, 'paid ravi 1000 from ICICI bank'))!.accountId).not.toBe(hdfc);
    expect(from(await send(w, 'purchased from ram traders 1100 on credit'))).toMatchObject({ account: null, kind: 'purchase' });
    expect(from(await send(w, 'sold goods 5000 to Kumar'))).toMatchObject({ account: null, kind: 'sale' });
  });
});

it('messages sent before the balance are not taken from it: the balance told is what was left after them', async () => {
  const w = await business();
  const tea = await send(w, 'tea 10 expense');
  expect(tea!.accountId).toBeNull();
  await send(w, 'i had opening starting balance of 22000 city union bank');
  const now = async (id: string) => (await withFirm(w.firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, id))))[0]!.accountId;
  expect(await now(tea!.id)).toBeNull();
  expect((await send(w, 'tea 15'))!.accountId).toBe((await bank(w, 'City Union Bank')).id);
});

it('no opening told: not guessed; two told one after another: the latest; two in one message: not guessed', async () => {
  const w = await business();
  expect((await send(w, 'tea 20'))!.accountId).toBeNull();
  await send(w, 'opening balance of 2000 in HDFC');
  await send(w, 'opening balance of 5000 in SBI');
  expect((await send(w, 'travel 250'))!.accountId).toBe((await bank(w, 'SBI')).id);
  expect((await send(w, 'tea 25 hdfc'))!.accountId).toBe((await bank(w, 'HDFC')).id);
  await send(w, 'opening balance hdfc 3000 and sbi 6000');
  expect((await send(w, 'travel 260'))!.accountId).toBeNull();
});

it('"opening balance" is never a payment, whatever the wording; with no bank it asks', async () => {
  const w = await business();
  for (const m of ['opening balance 500', 'opening balance Ravi 5000', 'opening balance city union']) expect(await send(w, m), m).toBeUndefined();
  expect(await send(w, 'openning ballance city union 500')).toBeUndefined();
  expect(Number((await bank(w, 'City Union Bank')).openingBalancePaise)).toBe(50_000);
});
