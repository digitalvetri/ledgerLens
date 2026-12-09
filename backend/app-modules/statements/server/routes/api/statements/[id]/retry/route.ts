import { bankStatements, eq } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { loadStatement, requeueIntake } from '../../shared';

type Ctx = { params: Promise<{ id: string }> };

/** "Retry": read the file again from the start (after a failure, or after fixing an account / key). */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('reconcile');
  await c.db(async (tx) => {
    const s = await loadStatement(tx, c.firmId, id);
    if (s.parseStatus === 'parsed') throw new HttpError(409, 'This statement has already been read');
    await tx.update(bankStatements).set({ parseStatus: 'queued', parseError: null }).where(eq(bankStatements.id, s.id));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'statement.retry', entity: 'bank_statement', entityId: s.id, meta: { from: s.parseStatus } });
  });
  await requeueIntake(c.firmId, id);
  return Response.json({ ok: true });
});
