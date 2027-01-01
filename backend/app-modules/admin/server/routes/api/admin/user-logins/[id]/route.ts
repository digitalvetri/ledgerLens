import { z } from 'zod';
import { system } from '@ledgerlens/db';
import { auth } from '../../../../../../../auth/server/auth';
import { HttpError, route } from '../../../../../../../shared/server/context';
import { apiSuperAdmin, authHeaders, ba, platformAudit } from '../../../../../admin';
import { deleteFirmAndFiles } from '../../../../../delete-firm';
import { loadUserLogin } from '../../../../../user-logins';

type Ctx = { params: Promise<{ id: string }> };

async function target(id: string, adminId: string) {
  const u = await loadUserLogin(id);
  if (!u) throw new HttpError(404, 'User account not found');
  if (u.row.userId === adminId) throw new HttpError(400, 'This is your own account. You cannot do this here.');
  return u.row;
}

/** Block: signed out everywhere, cannot sign in, and nothing more is read (so no AI cost). Unblock puts both back. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const s = await apiSuperAdmin();
  const b = z.discriminatedUnion('action', [z.object({ action: z.literal('block'), reason: z.string().trim().max(300).optional() }), z.object({ action: z.literal('unblock') })]).parse(await req.json());
  const u = await target(id, s.user.id);
  const headers = await authHeaders();
  if (b.action === 'block') {
    await system.adminSetFirmStatus(id, 'suspended');
    if (u.userId) await ba(auth.api.banUser({ headers, body: { userId: u.userId, banReason: b.reason || undefined } }));
  } else {
    if (u.userId) await ba(auth.api.unbanUser({ headers, body: { userId: u.userId } }));
    await system.adminSetFirmStatus(id, 'active');
  }
  await platformAudit({ actorUserId: s.user.id, action: `admin.user_login_${b.action}`, entity: 'firm', entityId: id, meta: { name: u.business, email: u.email, ...(b.action === 'block' && b.reason ? { reason: b.reason } : {}) } });
  return Response.json({ ok: true });
});

/** Delete for good: the business, its books and files, and the sign-in (kept when it also belongs to another organization). */
export const DELETE = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const s = await apiSuperAdmin();
  const { confirmName } = z.object({ confirmName: z.string() }).parse(await req.json());
  const u = await target(id, s.user.id);
  if (confirmName.trim() !== u.business.trim()) throw new HttpError(400, 'Type the business name exactly to confirm');
  const elsewhere = u.userId ? (await system.adminUserMemberships(u.userId)).some((m) => m.firm_id !== id) : true;
  const files = await deleteFirmAndFiles(id);
  if (u.userId && !elsewhere) await ba(auth.api.removeUser({ headers: await authHeaders(), body: { userId: u.userId } }));
  await platformAudit({ actorUserId: s.user.id, action: 'admin.user_login_delete', entity: 'firm', entityId: id, meta: { name: u.business, email: u.email, files, signInRemoved: !elsewhere } });
  return Response.json({ ok: true });
});
