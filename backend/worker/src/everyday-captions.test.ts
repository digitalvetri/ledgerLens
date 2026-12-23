/**
 * Everyday messages of any trade, each with the account(s) a bookkeeper would accept (`HOLD`: asking is right), through
 * the real reader and Books (real Postgres, no AI). `text|account|account…` in __fixtures__/everyday-captions.txt.
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, expect, it, vi } from 'vitest';
import { captures, closeAppDb, deCapturePostings, deLedgers, deVoucherEntries, deVouchers, entryProofs, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { parseTextCapture } from './processors/parse-text';
import { booksSync } from './processors/books-sync';
vi.mock('server-only', () => ({}));
const ALL = readFileSync(new URL('./__fixtures__/everyday-captions.txt', import.meta.url), 'utf8').trim().split('\n').map((l) => { const [m, ...w] = l.split('|'); return { m: m!, w }; });
afterAll(() => closeAppDb());
// Split over several clients, as one client's Books would tie unrelated messages together.
const PER = 71;
it.concurrent.each(Array.from({ length: Math.ceil(ALL.length / PER) }, (_, i) => i))('each lands on its account, or is asked (part %i)', async (part) => {
  const T = ALL.slice(part * PER, (part + 1) * PER);
  const { firmId } = await makeFirm();
  const g = await makeGroup(firmId, { clientName: 'Annai Traders' });
  const ids: string[] = [];
  for (const [i, t] of T.entries()) {
    const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({ firmId, clientId: g.clientId, clientGroupId: g.groupId, waMessageId: `ZZ${randomUUID().slice(0, 12)}`, messageTs: new Date(Date.UTC(2026, 10, 1 + (i % 28), 5, i % 60)), kind: 'text', textBody: t.m, status: 'queued' }).returning());
    await parseTextCapture(firmId, c!.id); ids.push(c!.id);
  }
  await booksSync(firmId, g.clientId);
  const wrong: string[] = [];
  for (const [i, t] of T.entries()) {
    const out = await withFirm(firmId, async (tx) => {
      const [p] = await tx.select().from(entryProofs).where(eq(entryProofs.captureId, ids[i]!));
      if (!p) return 'NO ENTRY';
      const [x] = await tx.select().from(transactions).where(eq(transactions.id, p.transactionId));
      const [q] = await tx.select().from(deCapturePostings).where(eq(deCapturePostings.transactionId, p.transactionId));
      if (!q?.voucherId || q.status !== 'posted') return `HOLD ${x!.validationFlags.join(',')} ${q?.error ?? ''}`;
      const [v] = await tx.select().from(deVouchers).where(eq(deVouchers.id, q.voucherId));
      const ls = await tx.select({ n: deLedgers.name, t: deVoucherEntries.entryType }).from(deVoucherEntries).innerJoin(deLedgers, eq(deLedgers.id, deVoucherEntries.ledgerId)).where(eq(deVoucherEntries.voucherId, v!.id));
      return `${v!.voucherTypeCode} ${ls.filter((l) => l.t === (x!.direction === 'inflow' ? 'cr' : 'dr')).map((l) => l.n).join('+')}`;
    });
    const good = t.w.some((w) => w === 'HOLD' ? out.startsWith('HOLD') : !out.startsWith('HOLD') && new RegExp(w, 'i').test(out));
    if (!good) wrong.push(`${t.m} => ${out.slice(0, 170)}`);
  }
  expect(wrong).toEqual([]);
}, 300000);
