import { takeExcelCopy } from '@ledgerlens/db/backup';
import { backupExcelState, enqueueBackupExcel } from '@ledgerlens/server/db-health';
import { apiSuperAdmin, platformAudit } from '../../../../../../admin';
import { findBackup } from '../../../../../../backup-files';
import { HttpError, route } from '../../../../../../../../shared/server/context';

type Ctx = { params: Promise<{ name: string }> };

/** Start making the Excel copy of one backup (platform admins only). The worker does it: see worker/src/ops/backup-excel.ts. */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  const s = await apiSuperAdmin();
  const { name } = await params;
  if (!(await findBackup(name))) throw new HttpError(404, 'This backup is no longer kept');
  await enqueueBackupExcel(name, s.user.email);
  await platformAudit({ actorUserId: s.user.id, action: 'admin.backup_excel', entity: 'ops_run', meta: { name } });
  return Response.json({ ok: true }, { status: 202 });
});

/** ?state=1 tells if the copy is ready; without it, the file itself (once: it is removed from the storage when it is taken). */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await apiSuperAdmin();
  const { name } = await params;
  if (!(await findBackup(name))) throw new HttpError(404, 'This backup is no longer kept');
  if (new URL(req.url).searchParams.has('state')) return Response.json({ state: await backupExcelState(name) }, { headers: { 'cache-control': 'no-store' } });
  const xlsx = await takeExcelCopy(name);
  if (!xlsx) throw new HttpError(404, 'Press View in Excel again');
  return new Response(new Uint8Array(xlsx), {
    headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-length': String(xlsx.length),
      'content-disposition': `attachment; filename="backup-${name.replace(/\.dump\.enc$/, '')}.xlsx"`, 'cache-control': 'no-store',
    },
  });
});
