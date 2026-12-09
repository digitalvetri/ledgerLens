import { z } from 'zod';
import { formatInr } from '@ledgerlens/core/money';
import { and, eq, inArray, notInArray, transactions } from '@ledgerlens/db';
import { apiFirm, HttpError, route } from '../../../../../../../shared/server/context';
import { sendToClientGroup } from '../../../../../../../whatsapp/server/wa-send';

const body = z.object({ txIds: z.array(z.uuid()).min(1).max(500), groupId: z.uuid().optional() });

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (t: Date) => {
  const x = new Date(t.getTime() + 330 * 60_000);
  return `${String(x.getUTCDate()).padStart(2, '0')} ${MON[x.getUTCMonth()]} ${x.getUTCFullYear()}`;
};
const amt = (p: number) => formatInr(p).replace(/\.00$/, '');
const short = (n: string) => (n.length > 40 ? `${n.slice(0, 40)}…` : n);

/**
 * "Ask client" on the Ledger page: ALL the entries in Suspense A/c (no proof says who or what they were) go to the
 * client's WhatsApp group in ONE numbered message (one send, however many entries; 500 keeps it well under
 * WhatsApp's text size). Manual click, shared daily limit with "Ask in group", audited.
 */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id: clientId } = await params;
  const c = await apiFirm('ask_in_group');
  const b = body.parse(await req.json());
  const rows = await c.db((tx) =>
    tx
      .select({ id: transactions.id, txnAt: transactions.txnAt, amountPaise: transactions.amountPaise, direction: transactions.direction, narration: transactions.narration, remarks: transactions.remarks })
      .from(transactions)
      .where(and(eq(transactions.firmId, c.firmId), eq(transactions.clientId, clientId), inArray(transactions.id, b.txIds), notInArray(transactions.reviewState, ['rejected', 'duplicate']))),
  );
  const lines = rows.filter((r) => r.txnAt && r.amountPaise).sort((a, z2) => a.txnAt!.getTime() - z2.txnAt!.getTime());
  if (!lines.length) throw new HttpError(404, 'No such entries for this client');
  const line = (r: (typeof lines)[number]) => {
    const note = (r.narration ?? r.remarks ?? '').trim();
    return `₹${amt(r.amountPaise!).slice(1)} ${r.direction === 'inflow' ? 'received' : 'paid'} on ${day(r.txnAt!)}${note ? ` (${short(note)})` : ''}`;
  };
  const text =
    lines.length === 1
      ? `Please send the bill / proof, or tell us who this was and what it was for: ${line(lines[0]!)}.`
      : [`Please send the bill / proof, or tell us who and what these ${lines.length} were for:`, ...lines.map((r, i) => `${i + 1}. ${line(r)}`)].join('\n');
  const r = await sendToClientGroup(c, { clientId, groupId: b.groupId, text, action: 'wa.ask_suspense', entity: 'client', entityId: clientId, meta: { txIds: lines.map((l) => l.id) } });
  return Response.json({ ok: true, ...r, asked: lines.length, text });
});
