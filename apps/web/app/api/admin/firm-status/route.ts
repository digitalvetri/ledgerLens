import { system, withFirm } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiSuperAdmin } from '@/lib/admin';
import { route } from '@/lib/context';

/** Suspend or reactivate a firm's licence (super-admin). Logged in the firm's audit log. */
export const POST = route(async (req: Request) => {
  const s = await apiSuperAdmin();
  const f = await req.formData();
  const firmId = String(f.get('firmId') ?? '');
  const status = f.get('status') === 'suspended' ? 'suspended' : 'active';
  if (!/^[0-9a-f-]{36}$/.test(firmId) || !(await system.firmExists(firmId))) return new Response('not found', { status: 404 });
  await system.adminSetFirmStatus(firmId, status);
  await withFirm(firmId, (tx) => audit(tx, { firmId, actorUserId: s.user.id, action: `admin.licence_${status}`, entity: 'firm', entityId: firmId, meta: { admin: s.user.email } }));
  return Response.redirect(new URL('/admin', req.url), 303);
});
