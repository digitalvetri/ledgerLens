import { z } from 'zod';
import { and, asc, bankAccounts, clients, eq } from '@ledgerlens/db';
import { audit, last4FromMasked } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../shared/server/context';
import { accountDTO, createSchema } from './shared';

/** GET ?clientId= → the client's accounts (bank + Cash). */
export const GET = route(async (req: Request) => {
  const c = await apiFirm('read');
  const clientId = z.uuid().parse(new URL(req.url).searchParams.get('clientId'));
  const rows = await c.db((tx) =>
    tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.clientId, clientId))).orderBy(asc(bankAccounts.kind), asc(bankAccounts.bankName)),
  );
  return Response.json({ accounts: rows.map(accountDTO) });
});

/** Add a bank account to a client. The last 4 digits must be unique per client (that is how statements find it). */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('manage_clients');
  const b = createSchema.parse(await req.json());
  const last4 = last4FromMasked(b.accountMasked);
  const row = await c.db(async (tx) => {
    const [cl] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, b.clientId)));
    if (!cl) throw new HttpError(404, 'Client not found');
    if (last4) {
      const [dup] = await tx.select({ id: bankAccounts.id }).from(bankAccounts).where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.clientId, b.clientId), eq(bankAccounts.last4, last4)));
      if (dup) throw new HttpError(409, `This client already has an account ending ${last4}`);
    }
    const [a] = await tx
      .insert(bankAccounts)
      .values({
        firmId: c.firmId,
        clientId: b.clientId,
        kind: 'bank',
        bankName: b.bankName,
        accountMasked: b.accountMasked,
        last4,
        ifsc: b.ifsc ?? null,
        nickname: b.nickname || null,
        accountType: b.accountType ?? null,
        calledAs: b.calledAs || null,
        openingBalancePaise: b.openingBalancePaise ?? 0,
        openingDate: b.openingDate ?? null,
      })
      .returning();
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'bank_account.create', entity: 'bank_account', entityId: a!.id, meta: { clientId: b.clientId, bankName: b.bankName, last4 } });
    return a!;
  });
  return Response.json({ account: accountDTO(row) }, { status: 201 });
});
