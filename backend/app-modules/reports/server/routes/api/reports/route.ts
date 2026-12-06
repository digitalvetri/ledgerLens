import { z } from 'zod';
import { apiFirm, HttpError, route } from '../../../../../shared/server/context';
import { createShareLink } from '../../../share';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const body = z.object({
  clientId: z.uuid(),
  from: z.string().regex(ISO),
  to: z.string().regex(ISO),
  accountIds: z.array(z.uuid()).max(20).default([]),
  mode: z.enum(['live', 'snapshot']),
  pin: z.string().regex(/^\d{4}$/, 'PIN must be 4 digits').nullable().optional(),
  expiresDays: z.union([z.literal(0), z.literal(7), z.literal(30), z.literal(90)]).nullable().optional(),
  showProofs: z.boolean().default(true),
  allowPeriodChange: z.boolean().default(false),
  periodPreset: z.string().max(20).nullable().optional(),
});

/** §8.1 create a client report link (live or snapshot). The raw link is returned once. */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('share_reports');
  const b = body.parse(await req.json());
  if (b.from > b.to) throw new HttpError(400, 'from must be before to');
  const r = await c.db((tx) => createShareLink(tx, c.firmId, c.user.id, b));
  return Response.json({ id: r.link.id, url: r.url, token: r.token, mode: r.link.mode, version: r.version }, { status: 201 });
});
