import 'server-only'
import { z } from 'zod'
import { and, deCapturePostings, deVouchers, eq, kanakkuRecords, type Tx } from '@ledgerlens/db'
import { audit, lockClient, publish, scheduleRetally } from '@ledgerlens/server'
import { answerLine, answerPaid, answerRecord, linesInDoubt, replacedBy, type KanakkuScope } from '@ledgerlens/server/kanakku-records'
import type { OwnerContext } from '../../owner/server/owner'
import { HttpError } from '../../shared/server/context'
import { currentCtx } from './lib/prisma'
import { inOwnerBooks } from './ownerVouchers'
import { BookkeepingVoucherService } from './services/BookkeepingVoucherService'

export const askSchema = z.object({ choice: z.string().max(80), date: z.iso.date().optional(), amountPaise: z.number().int().positive().optional(), accountId: z.union([z.uuid(), z.literal('bank')]).optional() });

/** The user's answer to one of these questions. */
export async function answerKanakku(o: OwnerContext, id: string, input: unknown): Promise<void> {
  const a = askSchema.parse(input), gone = () => new HttpError(404, 'This question is already answered.');
  const rowOf = async (tx: Tx) => (await tx.select().from(kanakkuRecords).where(and(eq(kanakkuRecords.firmId, o.firmId), eq(kanakkuRecords.clientId, o.clientId), eq(kanakkuRecords.id, id))))[0];
  const first = await o.db(rowOf);
  if (!first) throw gone();
  // The voucher of what is replaced or taken out goes first, even one the user changed: this is their own word on it.
  const old = first.question ? replacedBy(first, a.choice) : null;
  if (old) await dropVoucher(o, old);
  await o.db(async (tx) => {
    await lockClient(tx, o.clientId);
    const row = await rowOf(tx);
    if (!row) throw gone();
    const s: KanakkuScope = { firmId: o.firmId, clientId: o.clientId, businessId: row.businessId };
    if (a.choice === 'noline' || a.choice.startsWith('line:')) {
      const d = (await linesInDoubt(tx, o.firmId, o.clientId)).find((l) => l.row.id === id);
      if (!d || !(await answerLine(tx, o.firmId, d, a.choice === 'noline' ? null : a.choice.slice(5)))) throw gone();
    } else if (row.question?.kind === 'paid') {
      if (a.choice === 'leave') await tx.update(kanakkuRecords).set({ state: 'removed_by_user', question: null, updatedAt: new Date() }).where(eq(kanakkuRecords.id, id));
      else {
        if (!a.date || !a.amountPaise || !a.accountId) throw new HttpError(400, 'Say the day, the amount and the account');
        const r = await answerPaid(tx, s, row, { date: a.date, amountPaise: a.amountPaise, accountId: a.accountId === 'bank' ? null : a.accountId });
        if (r !== 'ok') throw r === 'closed' ? new HttpError(409, 'That day is in a year that is closed in your books.') : r === 'account' ? new HttpError(400, 'Choose the account') : gone();
      }
    } else if ((await answerRecord(tx, s, row, a.choice, o.user.id)) === 'gone') throw gone();
    await audit(tx, { firmId: o.firmId, actorUserId: o.user.id, action: 'kanakku.answer', entity: 'kanakku_record', entityId: id, meta: { kind: row.question?.kind ?? 'line', choice: a.choice.split(':')[0] } });
  });
  await o.db((tx) => scheduleRetally(tx, o.firmId, o.clientId, null, 'kanakku-answer'));
  await publish(o.firmId, { type: 'books', clientId: o.clientId, posted: 0, cancelled: 0, failed: 0 }).catch(() => undefined);
}

async function dropVoucher(o: OwnerContext, entryId: string) {
  await inOwnerBooks(o, 'none', async (session, companyId) => {
    const { tx } = currentCtx(), post = and(eq(deCapturePostings.firmId, o.firmId), eq(deCapturePostings.tallyCompanyId, companyId), eq(deCapturePostings.transactionId, entryId));
    const vs = await tx.select({ id: deVouchers.id, status: deVouchers.status }).from(deCapturePostings).innerJoin(deVouchers, eq(deVouchers.id, deCapturePostings.voucherId)).where(post);
    for (const v of vs) if (v.status === 'active') await BookkeepingVoucherService.cancel(session, companyId, v.id, 'Replaced or removed as you answered about Kanakku');
    await tx.delete(deCapturePostings).where(post);
    return 'done';
  });
}
