import { z } from 'zod';
import { and, bankLines, bankStatements, eq } from '@ledgerlens/db';
import { audit, enqueue } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../../shared/server/context';

const IGNORE_REASONS = ['no_proof_needed', 'bank_charge', 'own_transfer', 'interest', 'gst_on_charges', 'sms_charge', 'cash_deposit', 'personal', 'other'] as const;
const body = z.object({ reason: z.enum(IGNORE_REASONS).optional(), undo: z.boolean().optional() });

type Ctx = { params: Promise<{ id: string }> };

/**
 * "No proof needed" on a bank line (it leaves the Missing proof list), or Undo. A matched line cannot be ignored and
 * Undo never touches a matched line. Re-tallies the client a minute later (debounced).
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('reconcile');
  const b = body.parse(await req.json());
  if (!b.undo && !b.reason) throw new HttpError(400, 'reason required');
  const clientId = await c.db(async (tx) => {
    const [row] = await tx
      .select({ id: bankLines.id, matchState: bankLines.matchState, ignoreReason: bankLines.ignoreReason, clientId: bankStatements.clientId })
      .from(bankLines)
      .innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
      .where(and(eq(bankLines.firmId, c.firmId), eq(bankLines.id, id)));
    if (!row) throw new HttpError(404, 'Bank line not found');
    if (row.matchState === 'matched') throw new HttpError(409, 'This line already has its proof — unmatch it on the Reconcile screen first');
    if (b.undo) {
      await tx.update(bankLines).set({ ignoreReason: null, matchState: 'unmatched' }).where(and(eq(bankLines.id, id), eq(bankLines.matchState, 'ignored')));
    } else {
      await tx.update(bankLines).set({ ignoreReason: b.reason!, matchState: 'ignored' }).where(eq(bankLines.id, id));
    }
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: b.undo ? 'bank_line.unignore' : 'bank_line.ignore', entity: 'bank_line', entityId: id, meta: { reason: b.reason ?? null, previous: row.ignoreReason } });
    return row.clientId;
  });
  await enqueue('reconcile', { firmId: c.firmId, clientId, reason: 'line-ignore' }, { jobId: `tally-${clientId}-${Math.floor(Date.now() / 60_000)}`, delay: 60_000 });
  return Response.json({ ok: true });
});
