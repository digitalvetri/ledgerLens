import { cookies } from 'next/headers';
import { system, withFirm } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiSuperAdmin } from '../../../../admin';
import { clientIp, IMPERSONATE_COOKIE, route } from '../../../../../../shared/server/context';

/** Read-only impersonation (§14.12). Start/stop are logged in the target firm's audit log. */
export const POST = route(async (req: Request) => {
  const s = await apiSuperAdmin();
  const form = await req.formData();
  const jar = await cookies();
  const current = jar.get(IMPERSONATE_COOKIE)?.value;
  if (form.get('stop')) {
    if (current) await withFirm(current, (tx) => audit(tx, { firmId: current, actorUserId: s.user.id, action: 'admin.impersonate_stop', entity: 'firm', entityId: current }));
    jar.delete(IMPERSONATE_COOKIE);
    return Response.redirect(new URL('/admin', req.url), 303);
  }
  const firmId = String(form.get('firmId') ?? '');
  if (!/^[0-9a-f-]{36}$/.test(firmId) || !(await system.firmExists(firmId))) return new Response('not found', { status: 404 });
  const ip = await clientIp();
  await withFirm(firmId, (tx) => audit(tx, { firmId, actorUserId: s.user.id, action: 'admin.impersonate_start', entity: 'firm', entityId: firmId, ip, meta: { admin: s.user.email } }));
  jar.set(IMPERSONATE_COOKIE, firmId, { httpOnly: true, sameSite: 'strict', path: '/', maxAge: 3600, secure: process.env.APP_URL?.startsWith('https') });
  return Response.redirect(new URL('/dashboard', req.url), 303);
});
