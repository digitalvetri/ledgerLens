import { cookies } from 'next/headers';
import { z } from 'zod';
import { randomToken } from '@ledgerlens/core';
import { eq, firms, system, withFirm } from '@ledgerlens/db';
import { FIRM_COOKIE, getApprovalStatus, getSession, HttpError, isSuperAdmin, route } from '../../../../../shared/server/context';

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN')
    .optional()
    .or(z.literal('')),
  monthlyVolume: z.enum(['lt1k', '1to5k', 'gt5k']).optional(),
});

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'firm';

/** J1: create firm + owner membership. */
export const POST = route(async (req: Request) => {
  const s = await getSession();
  if (!s) throw new HttpError(401, 'unauthenticated');
  if (!isSuperAdmin(s.user) && (await getApprovalStatus(s.user.id)) !== 'approved') throw new HttpError(403, 'Your account is waiting for approval');
  // Company accounts are for the company: a User login never makes one.
  for (const m of await system.userMemberships(s.user.id)) {
    const [f] = await withFirm(m.firm_id, (tx) => tx.select({ kind: firms.kind }).from(firms).where(eq(firms.id, m.firm_id)));
    if (f?.kind === 'user') throw new HttpError(403, 'Company accounts are created by the administrator.');
  }
  const body = schema.parse(await req.json());
  const slug = `${slugify(body.name)}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4)}`;
  const firmId = await system.createFirm({ name: body.name, slug, userId: s.user.id });
  await withFirm(firmId, (tx) => tx.update(firms).set({ gstin: body.gstin || null, monthlyVolume: body.monthlyVolume ?? null }).where(eq(firms.id, firmId)));
  (await cookies()).set(FIRM_COOKIE, firmId, { httpOnly: true, sameSite: 'lax', path: '/', secure: process.env.APP_URL?.startsWith('https') });
  return Response.json({ firmId }, { status: 201 });
});
