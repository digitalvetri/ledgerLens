import ExcelJS from 'exceljs';
import { z } from 'zod';
import { appDb, eq, user } from '@ledgerlens/db';
import { createUserBusiness } from '../../../../../../owner/server/create-business';
import { auth } from '../../../../../../auth/server/auth';
import { apiSuperAdmin, authHeaders, ba, platformAudit } from '../../../../admin';
import { istDate } from '../../../../../../shared/ui/format';
import { KANAKKU_LABEL, STATE_LABEL } from '../../../../../user-login-rows';
import { loadUserLogins } from '../../../../user-logins';
import { HttpError, route } from '../../../../../../shared/server/context';

export const userLoginSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email().toLowerCase(),
  password: z.string().min(10).max(128),
  businessName: z.string().trim().min(2).max(120),
  gstin: z.string().trim().toUpperCase().max(15).optional().or(z.literal('')),
});

/**
 * Create a User login (platform admin): a business that keeps its own books with no accounting firm.
 * Behind it: a firm of kind 'user' (already onboarded) that the user owns, with exactly one client — their business.
 * The user only sees the simple /my screens; the usual pipeline (captions, Ledger, Books) runs in the background.
 */
export const POST = route(async (req: Request) => {
  const s = await apiSuperAdmin();
  const b = userLoginSchema.parse(await req.json());
  const [taken] = await appDb().select({ id: user.id }).from(user).where(eq(user.email, b.email));
  if (taken) throw new HttpError(409, 'A user with this email already exists.');
  const created = await ba(auth.api.createUser({ headers: await authHeaders(), body: { email: b.email, name: b.name, password: b.password, role: 'user' } }));
  const userId = created.user.id;
  await appDb().update(user).set({ approvalStatus: 'approved', emailVerified: true }).where(eq(user.id, userId));
  const { firmId, clientId } = await createUserBusiness({
    userId, userName: b.name, email: b.email, businessName: b.businessName, gstin: b.gstin, actorUserId: s.user.id, action: 'admin.user_login_create',
  });
  await platformAudit({ actorUserId: s.user.id, action: 'admin.user_login_create', entity: 'firm', entityId: firmId, meta: { business: b.businessName, owner: b.email } });
  return Response.json({ id: firmId, userId, clientId }, { status: 201 });
});

/** All User logins as an Excel file: the same counts as the list, nothing from their books. */
export const GET = route(async () => {
  const s = await apiSuperAdmin();
  const rows = await loadUserLogins();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('User accounts', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [
    { header: 'Business', key: 'business', width: 30 }, { header: 'Name', key: 'name', width: 24 }, { header: 'Email', key: 'email', width: 32 }, { header: 'Status', key: 'state', width: 18 },
    { header: 'Joined', key: 'joined', width: 14 }, { header: 'Last active', key: 'last', width: 14 }, { header: 'Sent (all)', key: 'sentTotal', width: 11 }, { header: 'Sent this month', key: 'sentMonth', width: 16 },
    { header: 'Read by AI this month', key: 'readMonth', width: 21 }, { header: 'Vouchers', key: 'vouchers', width: 10 }, { header: 'Not read', key: 'failed', width: 10 }, { header: 'In Review', key: 'review', width: 10 },
    { header: 'AI cost this month ($)', key: 'aiCostUsd', width: 21, style: { numFmt: '0.0000' } }, { header: 'AI cost in all ($)', key: 'aiCostTotalUsd', width: 18, style: { numFmt: '0.0000' } }, { header: 'Kanakku', key: 'kanakku', width: 15 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const r of rows) ws.addRow({ ...r, state: STATE_LABEL[r.state], joined: istDate(r.createdAt), last: r.lastActive ? istDate(r.lastActive) : 'Never', kanakku: KANAKKU_LABEL[r.kanakku] });
  await platformAudit({ actorUserId: s.user.id, action: 'admin.user_logins_export', entity: 'firm', meta: { rows: rows.length } });
  return new Response(new Uint8Array(await wb.xlsx.writeBuffer() as ArrayBuffer), {
    headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': 'attachment; filename="user-accounts.xlsx"', 'cache-control': 'no-store' },
  });
});
