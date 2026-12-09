import { z } from 'zod';
import { and, auditLog, entryProofs, eq, inArray, transactions } from '@ledgerlens/db';
import { attachProof, releaseBankLine, scheduleRetally } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';

const UUID = /^[0-9a-f-]{36}$/i;

/** Candidates for "is this the same payment?" (flag POSSIBLE_SAME_PAYMENT), shown side by side in Review. */
export const GET = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  if (!UUID.test(id)) throw new HttpError(404, 'not found');
  const c = await apiFirm('read');
  return Response.json(
    await c.db(async (tx) => {
      const [t] = await tx.select().from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, id)));
      if (!t) throw new HttpError(404, 'not found');
      const ids = ((t.extractionRaw as { candidates?: string[] } | null)?.candidates ?? []).filter((x) => UUID.test(x));
      if (!ids.length) return { candidates: [] };
      const rows = await tx.select().from(transactions).where(and(eq(transactions.firmId, c.firmId), inArray(transactions.id, ids)));
      return {
        candidates: rows.map((r) => ({ id: r.id, shortId: r.shortId, amountPaise: r.amountPaise, txnAt: r.txnAt?.toISOString() ?? null, partyName: r.partyName ?? r.payeeName ?? r.payerName, utr: r.utr, source: r.source, captureId: r.captureId, reviewState: r.reviewState })),
      };
    }),
  );
});

const body = z.discriminatedUnion('action', [z.object({ action: z.literal('attach'), targetId: z.string().regex(UUID) }), z.object({ action: z.literal('different') })]);

/**
 * "Same payment: attach" — this entry's proofs move to the chosen entry and this entry becomes a duplicate
 * (one payment = one entry). "Different payment" — the flag is cleared; the entry stays.
 */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  const b = body.parse(await req.json());
  return Response.json(
    await c.db(async (tx) => {
      const [t] = await tx.select().from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, id)));
      if (!t) throw new HttpError(404, 'not found');
      if (b.action === 'different') {
        const flags = t.validationFlags.filter((f) => f !== 'POSSIBLE_SAME_PAYMENT');
        await tx.update(transactions).set({ validationFlags: flags }).where(eq(transactions.id, id));
        await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'entry.different_payment', entity: 'transaction', entityId: id, meta: {} });
        return { ok: true, flags };
      }
      const [target] = await tx.select().from(transactions).where(and(eq(transactions.firmId, c.firmId), eq(transactions.id, b.targetId)));
      if (!target || target.clientId !== t.clientId || target.id === t.id) throw new HttpError(400, 'pick an entry of the same client');
      const proofs = await tx.select().from(entryProofs).where(eq(entryProofs.transactionId, id));
      for (const p of proofs) await attachProof(tx, { firmId: c.firmId, entryId: target.id, captureId: p.captureId, kind: p.kind, fill: { partyName: t.partyName, billNo: t.billNo, payMode: t.payMode, cardLast4: t.cardLast4 }, actor: c.user.id });
      await tx
        .update(transactions)
        .set({ reviewState: 'duplicate', duplicateOf: target.id, validationFlags: t.validationFlags.filter((f) => f !== 'POSSIBLE_SAME_PAYMENT'), reviewedBy: c.user.id, reviewedAt: new Date() })
        .where(eq(transactions.id, id));
      await releaseBankLine(tx, c.firmId, t);
      await tx.insert(auditLog).values({ firmId: c.firmId, actorUserId: c.user.id, action: 'entry.same_payment', entity: 'transaction', entityId: id, meta: { targetId: target.id, proofs: proofs.length } });
      await scheduleRetally(tx, c.firmId, t.clientId, t.txnAt, 'same-payment');
      return { ok: true, entryId: target.id };
    }),
  );
});
