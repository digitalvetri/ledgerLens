import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { encryptSecret } from '@ledgerlens/core';
import { and, bankAccounts, bankStatements, eq } from '@ledgerlens/db';
import { audit, ensureBankAccount, last4FromMasked } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { loadClientBankAccount, loadStatement, requeueIntake } from '../../shared';

const body = z.object({
  password: z.string().min(1).max(128),
  remember: z.boolean().default(true),
  /** Optional: which account the file belongs to when it is not known yet. */
  bankAccountId: z.uuid().optional(),
  create: z.object({ bankName: z.string().trim().min(2).max(80), accountMasked: z.string().trim().max(30).regex(/\d{4}\D*$/) }).optional(),
});

type Ctx = { params: Promise<{ id: string }> };

/**
 * "Enter password" for a locked PDF. The password is stored AES-256-GCM encrypted on the bank account (that is where
 * statement-intake looks for it, so next month's statement opens by itself). It is never logged or returned.
 * remember=false: the password is removed again once this file has been read (or after 40 s).
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('reconcile');
  const b = body.parse(await req.json());
  const enc = encryptSecret(b.password, process.env.ENCRYPTION_KEY!);

  const accountId = await c.db(async (tx) => {
    const s = await loadStatement(tx, c.firmId, id);
    let acct: string | null = null;
    if (b.bankAccountId) acct = (await loadClientBankAccount(tx, c.firmId, s.clientId, b.bankAccountId)).id;
    else if (s.bankAccountId) acct = s.bankAccountId;
    const banks = acct
      ? []
      : await tx.select({ id: bankAccounts.id, last4: bankAccounts.last4 }).from(bankAccounts).where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.clientId, s.clientId), eq(bankAccounts.kind, 'bank')));
    if (!acct) {
      // detected last 4 digits (header or file name) → that account
      const last4 = last4FromMasked(s.accountMasked) ?? s.fileName?.match(/(?<!\d)(\d{4})(?!\d)(?!.*\d{4})/)?.[1] ?? null;
      acct = (last4 && banks.find((a) => a.last4 === last4)?.id) || null;
      if (!acct && b.create) acct = (await ensureBankAccount(tx, { firmId: c.firmId, clientId: s.clientId, bankName: b.create.bankName, accountMasked: b.create.accountMasked })).id;
      if (!acct && last4 && s.bankName && s.bankName !== 'Unknown bank') acct = (await ensureBankAccount(tx, { firmId: c.firmId, clientId: s.clientId, bankName: s.bankName, accountMasked: `XX${last4}` })).id;
      if (!acct && banks.length === 1) acct = banks[0]!.id;
    }
    if (!acct) throw new HttpError(400, 'Choose which bank account this file belongs to', { needAccount: true });
    await tx.update(bankAccounts).set({ pdfPasswordEnc: enc }).where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.id, acct)));
    await tx.update(bankStatements).set({ parseStatus: 'queued', parseError: null }).where(eq(bankStatements.id, s.id));
    // never the password itself
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'statement.password', entity: 'bank_statement', entityId: s.id, meta: { bankAccountId: acct, remember: b.remember } });
    return acct;
  });
  await requeueIntake(c.firmId, id);

  if (!b.remember) {
    let status = 'queued';
    for (let i = 0; i < 40 && (status === 'queued' || status === 'extracting'); i++) {
      await sleep(1000);
      status = (await c.db((tx) => loadStatement(tx, c.firmId, id))).parseStatus;
    }
    await c.db((tx) => tx.update(bankAccounts).set({ pdfPasswordEnc: null }).where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.id, accountId), eq(bankAccounts.pdfPasswordEnc, enc))));
    return Response.json({ ok: true, bankAccountId: accountId, parseStatus: status });
  }
  return Response.json({ ok: true, bankAccountId: accountId });
});
