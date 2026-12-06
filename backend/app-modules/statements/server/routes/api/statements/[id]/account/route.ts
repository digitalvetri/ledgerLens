import { z } from 'zod';
import { bankAccounts, bankStatements, eq } from '@ledgerlens/db';
import { audit, ensureBankAccount } from '@ledgerlens/server';
import { apiFirm, route } from '../../../../../../../shared/server/context';
import { loadClientBankAccount, loadStatement, requeueIntake } from '../../shared';

const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const body = z.union([
  z.object({ bankAccountId: z.uuid() }),
  z.object({
    create: z.object({
      bankName: z.string().trim().min(2).max(80),
      accountMasked: z.string().trim().max(30).regex(/\d{4}\D*$/, 'Enter at least the last 4 digits of the account number'),
      ifsc: z.string().trim().toUpperCase().regex(IFSC, 'IFSC looks like SBIN0001234').optional().or(z.literal('').transform(() => undefined)),
      nickname: z.string().trim().max(60).optional(),
    }),
  }),
]);

type Ctx = { params: Promise<{ id: string }> };

/** "Choose account": attach the statement to an existing bank account, or create one in one click, then re-read it. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('reconcile');
  const b = body.parse(await req.json());
  const out = await c.db(async (tx) => {
    const s = await loadStatement(tx, c.firmId, id);
    let accountId: string;
    let created = false;
    if ('bankAccountId' in b) {
      accountId = (await loadClientBankAccount(tx, c.firmId, s.clientId, b.bankAccountId)).id;
    } else {
      const r = await ensureBankAccount(tx, { firmId: c.firmId, clientId: s.clientId, bankName: b.create.bankName, accountMasked: b.create.accountMasked, ifsc: b.create.ifsc ?? null });
      accountId = r.id;
      created = r.created;
      if (created && b.create.nickname) await tx.update(bankAccounts).set({ nickname: b.create.nickname }).where(eq(bankAccounts.id, accountId));
      if (created) await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'bank_account.create', entity: 'bank_account', entityId: accountId, meta: { clientId: s.clientId, bankName: b.create.bankName, from: 'statement' } });
    }
    await tx.update(bankStatements).set({ bankAccountId: accountId, parseStatus: 'queued', parseError: null }).where(eq(bankStatements.id, s.id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'statement.account', entity: 'bank_statement', entityId: s.id, meta: { bankAccountId: accountId, created } });
    return { accountId, created };
  });
  await requeueIntake(c.firmId, id);
  return Response.json({ ok: true, ...out });
});
