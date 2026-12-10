/**
 * Six-phases Phase 4: a date is never guessed or skipped silently. An entry with no date cannot be approved; one that
 * is already approved / auto-approved with no date, or with a date / amount only worked out (message time, AI guess)
 * and never confirmed, goes back to Clarification with the reason when Books syncs — never posted, never invisible.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captures, closeAppDb, eq, transactions, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { holdKind } from '@ledgerlens/core/validate';
import { reviewTransaction } from '../../ledger/server/txn-actions';
import type { FirmContext } from '../../shared/server/context';

// Loaded by a non-literal path: Books (data-entry) is type-checked on its own, not through this module.
const AUTO_BOOKS = '../../data-entry/server/autoBooks';
const syncClientToBooks = async (f: string, c: string): Promise<{ posted: number }> => (await import(/* @vite-ignore */ AUTO_BOOKS)).syncClientToBooks(f, c);

let firmId: string, ownerId: string, clientId: string;
const ctx = () => ({ firmId, role: 'owner', user: { id: ownerId, name: 'o', email: 'o@t.local' }, firm: { settings: { max_amount_paise: 10_000_000_000 } }, db: <T,>(fn: (tx: Parameters<Parameters<typeof withFirm>[1]>[0]) => Promise<T>) => withFirm(firmId, fn, { userId: ownerId }), can: () => true }) as unknown as FirmContext;
const entry = (o: Partial<typeof transactions.$inferInsert> & { reviewState: 'auto_approved' | 'needs_review' }) => withFirm(firmId, async (tx) => {
  const [c] = await tx.insert(captures).values({ firmId, clientId, waMessageId: `t-${randomUUID()}`, messageTs: new Date('2026-11-12T06:00:00Z'), kind: 'image', imageKey: `${firmId}/t/${randomUUID()}.webp`, mime: 'image/webp', status: 'extracted' }).returning();
  return (await tx.insert(transactions).values({ firmId, clientId, captureId: c!.id, shortId: randomUUID().slice(0, 8), txnStatus: 'success', direction: 'outflow', amountPaise: 50_000, source: 'screenshot', ...o }).returning())[0]!;
});
const row = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(transactions).where(eq(transactions.id, id))))[0]!;

beforeAll(async () => {
  ({ firmId, ownerId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Dateless Co' }));
});
afterAll(() => closeAppDb());

describe('no guessed or silently skipped dates', () => {
  it('an entry with no date cannot be approved', async () => {
    const t = await entry({ reviewState: 'needs_review', txnAt: null });
    await expect(reviewTransaction(ctx(), t.id, { action: 'approve' })).rejects.toThrow(/Enter the date before approving/);
  });

  it('approved with no date, or auto-approved on the message time, is held for clarification — not posted', async () => {
    const noDate = await entry({ reviewState: 'auto_approved', txnAt: null });
    const msgTime = await entry({ reviewState: 'auto_approved', txnAt: new Date('2026-11-12T06:00:00Z'), valueSources: { amount: 'printed', date: 'message_time' } as never });
    const good = await entry({ reviewState: 'auto_approved', txnAt: new Date('2026-11-12T06:00:00Z'), valueSources: { amount: 'printed', date: 'printed' } as never });
    const r = await syncClientToBooks(firmId, clientId);
    expect(r.posted).toBe(1); // only the entry with a printed date
    for (const t of [noDate, msgTime]) {
      const now = await row(t.id);
      expect(now.reviewState).toBe('needs_review');
      expect(now.validationFlags).toContain('DATE_FROM_MESSAGE');
      expect(holdKind(now.validationFlags)).toBe('correction');
    }
    expect((await row(good.id)).reviewState).toBe('auto_approved');
  });
});
