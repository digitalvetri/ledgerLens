import { z } from 'zod';
import { and, bankAccounts, eq, transactionEdits, transactions } from '@ledgerlens/db';
import { audit, pairCashLeg, scheduleRetally } from '@ledgerlens/server';
import type { AccountingIntent } from '@ledgerlens/core/caption-accounting';
import { FLAG_META } from '@ledgerlens/core';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

const side = z.union([z.literal('cash'), z.uuid()]);
const body = z.object({ from: side, to: side });

/**
 * "Which bank account?": a person says which of the client's own accounts (or cash) the money left and reached. The
 * entry becomes a Contra of those two. Maker-checker as everywhere: the owner's choice posts it, anyone else's waits
 * for another person's approval.
 */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  const { from, to } = body.parse(await req.json());
  if (from === to) throw new HttpError(400, 'Choose two different accounts');
  return Response.json(
    await c.db(async (tx) => {
      const [t] = await tx.select().from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, id))).for('update');
      if (!t || !t.clientId) throw new HttpError(404, 'not found');
      const raw = (t.extractionRaw ?? {}) as { caption?: { acct?: AccountingIntent; flags?: string[] } & Record<string, unknown> };
      const was = raw.caption?.acct;
      const waiting = t.validationFlags.includes('BANK_UNCLEAR') || (t.validationFlags.includes('LEDGER_UNCLEAR') && !!(was?.contra || was?.ownMove));
      if (t.reviewState !== 'needs_review' || t.transferId || !waiting) throw new HttpError(409, 'This entry is not waiting for a bank account');
      const own = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.clientId, t.clientId), eq(bankAccounts.kind, 'bank')));
      for (const x of [from, to]) if (x !== 'cash' && !own.some((a) => a.id === x && !a.archivedAt)) throw new HttpError(400, 'That account does not belong to this client');
      const acct: AccountingIntent = {
        kind: 'contra', sure: true,
        contra: { from: from === 'cash' ? 'cash' : 'bank', to: to === 'cash' ? 'cash' : 'bank', fromId: from === 'cash' ? null : from, toId: to === 'cash' ? null : to },
      };
      const settled = ['BANK_UNCLEAR', 'LEDGER_UNCLEAR', 'DIRECTION_GUESSED'];
      const flags = t.validationFlags.filter((f) => !settled.includes(f));
      const done = c.role === 'owner' && t.amountPaise != null && !!t.txnAt && !flags.some((f) => FLAG_META[f as keyof typeof FLAG_META]?.severity === 'critical');
      const accountId = from === 'cash' ? to : from;
      await tx.update(transactions).set({
        accountId, accountSource: 'manual', partyName: null, payeeName: null, payerName: null, payMode: 'unknown', billKind: null,
        direction: from === 'cash' ? 'inflow' : 'outflow',
        validationFlags: flags,
        extractionRaw: { ...raw, caption: { text: '', purpose: null, head: null, ...raw.caption, flags: (raw.caption?.flags ?? []).filter((f) => !settled.includes(f)), acct } },
        ...(done ? { reviewState: 'approved' as const, reviewedBy: c.user.id, reviewedAt: new Date() } : {}),
      }).where(eq(transactions.id, id));
      await tx.insert(transactionEdits).values({ firmId: c.firmId, transactionId: id, userId: c.user.id, field: 'accountId', oldValue: t.accountId, newValue: `${from} → ${to}` });
      await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'transaction.own_move', entity: 'transaction', entityId: id, meta: { from, to } });
      if (done && (from === 'cash' || to === 'cash')) await pairCashLeg(tx, c.firmId, id);
      await scheduleRetally(tx, c.firmId, t.clientId, t.txnAt, 'own accounts chosen');
      return { ok: true, posted: done };
    }),
  );
});
