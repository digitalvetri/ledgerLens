import { z } from 'zod';
import { addCashTransfer, TransferError } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';

const schema = z.union([
  // From a missing-proof bank line: amount, date and account come from the line.
  z.object({ clientId: z.uuid(), kind: z.enum(['withdrawal', 'deposit']), bankLineId: z.uuid(), note: z.string().trim().max(500).nullish() }),
  z.object({
    clientId: z.uuid(),
    kind: z.enum(['withdrawal', 'deposit']),
    bankAccountId: z.uuid(),
    amountPaise: z.number().int().positive('Enter an amount above ₹0').max(1e13),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date'),
    note: z.string().trim().max(500).nullish(),
  }),
]);

/** POST /api/entries/transfer — cash withdrawn from / deposited in the bank: one bank entry + one cash entry. */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('review');
  const b = schema.parse(await req.json());
  if ('bankLineId' in b && !c.can('reconcile')) throw new HttpError(403, 'Your role cannot match bank lines');
  const out = await c.db(async (tx) => {
    try {
      return await addCashTransfer(tx, {
        firmId: c.firmId,
        userId: c.user.id,
        clientId: b.clientId,
        kind: b.kind,
        note: b.note ?? null,
        ...('bankLineId' in b ? { bankLineId: b.bankLineId } : { bankAccountId: b.bankAccountId, amountPaise: b.amountPaise, txnAt: new Date(`${b.date}T12:00:00+05:30`) }),
      });
    } catch (e) {
      if (e instanceof TransferError) throw new HttpError(400, e.message);
      throw e;
    }
  });
  return Response.json(out, { status: 201 });
});
