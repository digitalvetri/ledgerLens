import { apiFirm, route } from '../../../../../shared/server/context';
import { addManualEntry } from '../../../books';

/** POST /api/entries — "Add entry" on the client books screen (§5.4). Manual, approved, audited, re-tallied. */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('review');
  const body = (await req.json()) as Parameters<typeof addManualEntry>[3];
  const out = await c.db((tx) => addManualEntry(tx, c.firmId, c.user.id, body, { selfApprove: c.role === 'owner' }));
  return Response.json(out, { status: 201 });
});
