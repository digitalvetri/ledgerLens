import { cookies } from 'next/headers';
import { z } from 'zod';
import { system } from '@ledgerlens/db';
import { FIRM_COOKIE, getSession, route, HttpError } from '../../../../../../shared/server/context';

export const POST = route(async (req: Request) => {
  const s = await getSession();
  if (!s) throw new HttpError(401, 'unauthenticated');
  const { firmId } = z.object({ firmId: z.uuid() }).parse(await req.json());
  const ms = await system.userMemberships(s.user.id);
  if (!ms.some((m) => m.firm_id === firmId)) throw new HttpError(404, 'not found');
  (await cookies()).set(FIRM_COOKIE, firmId, { httpOnly: true, sameSite: 'lax', path: '/', secure: process.env.APP_URL?.startsWith('https') });
  return Response.json({ ok: true });
});

/** Link-follow firm switch: /api/me/firm?firmId=…&next=/t/… (membership verified). */
export const GET = route(async (req: Request) => {
  const s = await getSession();
  const url = new URL(req.url);
  const firmId = url.searchParams.get('firmId') ?? '';
  const next = url.searchParams.get('next') ?? '/dashboard';
  const safe = next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';
  if (!s) return Response.redirect(new URL(`/sign-in?next=${encodeURIComponent(safe)}`, url.origin), 302);
  const ms = await system.userMemberships(s.user.id);
  if (!ms.some((m) => m.firm_id === firmId)) throw new HttpError(404, 'not found');
  (await cookies()).set(FIRM_COOKIE, firmId, { httpOnly: true, sameSite: 'lax', path: '/', secure: process.env.APP_URL?.startsWith('https') });
  return Response.redirect(new URL(safe, url.origin), 302);
});
