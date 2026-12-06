import { z } from 'zod';
import { formatInr } from '@ledgerlens/core/money';
import { and, bankLines, eq, inArray } from '@ledgerlens/db';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';
import { sendToClientGroup } from '../../../../../../whatsapp/server/wa-send';

const body = z.object({ clientId: z.uuid(), lineIds: z.array(z.uuid()).min(1).max(20), groupId: z.uuid().optional() });

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const d = (t: Date) => {
  const x = new Date(t.getTime() + 330 * 60_000);
  return `${String(x.getUTCDate()).padStart(2, '0')} ${MON[x.getUTCMonth()]} ${x.getUTCFullYear()}`;
};
const amt = (p: number) => formatInr(p).replace(/\.00$/, '');
const short = (n: string) => (n.length > 40 ? `${n.slice(0, 40)}…` : n);

/**
 * "Ask for proof in group" (one line) and "Request all missing proofs" (up to 20 lines in ONE message).
 * Manual click, no quote, shared rate limit with "Ask in group", audited.
 */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('ask_in_group');
  const b = body.parse(await req.json());
  const lines = await c.db((tx) => tx.select().from(bankLines).where(and(eq(bankLines.firmId, c.firmId), inArray(bankLines.id, b.lineIds))));
  if (!lines.length) throw new HttpError(404, 'bank lines not found');
  lines.sort((a, z2) => a.postedAt.getTime() - z2.postedAt.getTime());
  const text =
    lines.length === 1
      ? `Please send proof for ₹${amt(lines[0]!.debitPaise || lines[0]!.creditPaise).slice(1)} on ${d(lines[0]!.postedAt)} (${short(lines[0]!.narration)}).`
      : [`Please send proof for these ${lines.length} bank transactions:`, ...lines.map((l, i) => `${i + 1}. ₹${amt(l.debitPaise || l.creditPaise).slice(1)} on ${d(l.postedAt)} (${short(l.narration)})`)].join('\n');
  const r = await sendToClientGroup(c, { clientId: b.clientId, groupId: b.groupId, text, action: 'wa.ask_for_proof', entity: 'client', entityId: b.clientId, meta: { lineIds: b.lineIds } });
  return Response.json({ ok: true, ...r, text });
});
