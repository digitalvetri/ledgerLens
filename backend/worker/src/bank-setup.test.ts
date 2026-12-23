/**
 * "I have these banks / this is my balance" before the regular screenshots: accounts are added and their openings
 * set, nothing is booked as a payment — the same for a firm's WhatsApp group and a User login's Send screen.
 * A person's figure is kept; a bank statement's opening is used over a message's.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, bankAccounts, bankStatements, captures, closeAppDb, eq, firms, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { parseTextCapture } from './processors/parse-text';

const DE = '@ledgerlens/modules/data-entry/server';
type Who = { firmId: string; clientId: string; groupId: string | null };
let firm: Who;
let owner: Who;
let at = Date.UTC(2026, 10, 1, 5, 0);

beforeAll(async () => {
  const f = await makeFirm();
  const g = await makeGroup(f.firmId);
  firm = { firmId: f.firmId, clientId: g.clientId, groupId: g.groupId };
  // A User login: its own one-client firm, messages typed on the Send screen (no WhatsApp group).
  const o = await makeFirm();
  const og = await makeGroup(o.firmId);
  await withFirm(o.firmId, (tx) => tx.update(firms).set({ kind: 'user' }).where(eq(firms.id, o.firmId)));
  owner = { firmId: o.firmId, clientId: og.clientId, groupId: null };
});
afterAll(async () => {
  await closeAppDb();
});

async function send(w: Who, text: string) {
  const [c] = await withFirm(w.firmId, (tx) => tx.insert(captures).values({ firmId: w.firmId, clientId: w.clientId, clientGroupId: w.groupId, waMessageId: `T${randomUUID().slice(0, 12)}`, messageTs: new Date((at += 60_000)), kind: 'text', textBody: text, status: 'queued' }).returning({ id: captures.id }));
  const out = await parseTextCapture(w.firmId, c!.id);
  const [cap] = await withFirm(w.firmId, (tx) => tx.select().from(captures).where(eq(captures.id, c!.id)));
  const entries = await withFirm(w.firmId, (tx) => tx.select().from(transactions).where(eq(transactions.captureId, c!.id)));
  return { out, cap: cap!, entries };
}
const accounts = (w: Who) => withFirm(w.firmId, (tx) => tx.select().from(bankAccounts).where(eq(bankAccounts.clientId, w.clientId)));

describe.each([['firm WhatsApp group', () => firm], ['User login Send screen', () => owner]] as const)('%s', (_name, who) => {
  it('banks first, then balances, then regular messages', async () => {
    const w = who();
    const intro = await send(w, 'I have SBI account 4821 and Kaveri bank 7736');
    expect(intro.entries).toHaveLength(0);
    expect(intro.cap.status).toBe('not_entry');
    expect(intro.cap.error).toMatch(/added SBI XX4821/i);

    for (const m of ['SBI current balance 45,000', 'Kaveri bank balance 1,20,500', 'cash in hand 8000']) {
      const r = await send(w, m);
      expect(r.entries, m).toHaveLength(0);
      expect(r.cap.status, m).toBe('not_entry');
    }
    const a = await accounts(w);
    const sbi = a.find((x) => x.bankName === 'SBI')!;
    const kaveri = a.find((x) => x.bankName === 'Kaveri Bank')!;
    const cash = a.find((x) => x.kind === 'cash')!;
    expect([sbi.last4, Number(sbi.openingBalancePaise), sbi.openingDate, sbi.openingFromMessage]).toEqual(['4821', 4_500_000, '2026-11-01', true]);
    expect([kaveri.last4, Number(kaveri.openingBalancePaise)]).toEqual(['7736', 12_050_000]);
    expect(Number(cash.openingBalancePaise)).toBe(800_000);

    // The regular messages that follow are entries as before, paid from the bank they name.
    const pay = await send(w, 'paid 2500 to Ravi for rent from SBI');
    expect(pay.entries).toHaveLength(1);
    expect(Number(pay.entries[0]!.amountPaise)).toBe(250_000);
    expect(pay.entries[0]!.accountId).toBe(sbi.id);
  });

  it('a balance with no bank, when the client has two banks, waits for a person (never a payment)', async () => {
    const r = await send(who(), 'balance 12000');
    expect(r.entries).toHaveLength(0);
    expect(r.cap.status).toBe('failed');
    expect(r.cap.error).toMatch(/ask which bank/i);
  });
});

describe('which figure wins', () => {
  it('a person\'s figure is kept; a later message does not replace it', async () => {
    const [sbi] = await withFirm(firm.firmId, (tx) => tx.select().from(bankAccounts).where(and(eq(bankAccounts.clientId, firm.clientId), eq(bankAccounts.bankName, 'SBI'))));
    await withFirm(firm.firmId, (tx) => tx.update(bankAccounts).set({ openingBalancePaise: 5_000_000, openingFromMessage: false }).where(eq(bankAccounts.id, sbi!.id)));
    const r = await send(firm, 'SBI balance 99,000');
    expect(r.cap.error).toMatch(/kept/);
    const [again] = await withFirm(firm.firmId, (tx) => tx.select().from(bankAccounts).where(eq(bankAccounts.id, sbi!.id)));
    expect(Number(again!.openingBalancePaise)).toBe(5_000_000);
  });

  it('a bank statement\'s printed opening is used over the message\'s', async () => {
    const [kaveri] = await withFirm(firm.firmId, (tx) => tx.select().from(bankAccounts).where(and(eq(bankAccounts.clientId, firm.clientId), eq(bankAccounts.bankName, 'Kaveri Bank'))));
    await withFirm(firm.firmId, (tx) => tx.insert(bankStatements).values({ firmId: firm.firmId, clientId: firm.clientId, bankAccountId: kaveri!.id, bankName: 'Kaveri Bank', fileKey: `t/${randomUUID()}`, parseStatus: 'parsed', status: 'parsed', openingBalancePaise: 11_000_000, periodStart: new Date('2026-10-01T00:00:00+05:30') }));
    // Loaded by name: Books keeps its own compiler settings, so it stays out of this package's type check.
    const { bankOpenings } = (await import(`${DE}/autoBooks`)) as { bankOpenings(...a: unknown[]): Promise<{ last4: string | null; opening: number | null; date: string | null }[]> };
    const o = await withFirm(firm.firmId, (tx) => bankOpenings(tx, firm.firmId, firm.clientId));
    const k = o.find((x) => x.last4 === '7736')!;
    expect([k.opening, k.date]).toEqual([11_000_000, '2026-10-01']);
  });
});
