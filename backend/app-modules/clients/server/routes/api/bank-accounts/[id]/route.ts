import { and, bankAccounts, eq } from '@ledgerlens/db';
import { audit, scheduleBooksSync } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';
import { accountDTO, patchSchema } from '../shared';

type Ctx = { params: Promise<{ id: string }> };

/** Nickname, opening balance + date, archive / restore. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('manage_clients');
  const b = patchSchema.parse(await req.json());
  const row = await c.db(async (tx) => {
    const [cur] = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.id, id)));
    if (!cur) throw new HttpError(404, 'Account not found');
    if (cur.kind === 'cash' && b.archived) throw new HttpError(400, 'The Cash account cannot be archived');
    const set: Partial<typeof bankAccounts.$inferInsert> = {};
    if (b.nickname !== undefined) set.nickname = b.nickname || null;
    if (b.accountType !== undefined) set.accountType = b.accountType;
    if (b.calledAs !== undefined) set.calledAs = b.calledAs || null;
    if (b.openingBalancePaise !== undefined) set.openingBalancePaise = b.openingBalancePaise;
    if (b.openingDate !== undefined) set.openingDate = b.openingDate;
    // A person's figure: no longer the client's message's, so no statement replaces it.
    if (b.openingBalancePaise !== undefined || b.openingDate !== undefined) set.openingFromMessage = false;
    if (b.archived !== undefined) set.archivedAt = b.archived ? (cur.archivedAt ?? new Date()) : null;
    if (!Object.keys(set).length) return cur;
    const [a] = await tx.update(bankAccounts).set(set).where(eq(bankAccounts.id, id)).returning();
    await audit(tx, {
      firmId: c.firmId,
      actorUserId: c.user.id,
      action: b.archived === true ? 'bank_account.archive' : b.archived === false ? 'bank_account.restore' : 'bank_account.update',
      entity: 'bank_account',
      entityId: id,
      meta: { fields: Object.keys(set) },
    });
    return a!;
  });
  // A new opening balance goes on the account's Books ledger too.
  if (b.openingBalancePaise !== undefined || b.openingDate !== undefined) await scheduleBooksSync(c.firmId, row.clientId, 'opening balance changed');
  return Response.json({ account: accountDTO(row) });
});
