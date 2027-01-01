import { downloadBackup } from '@ledgerlens/db/backup';
import { apiSuperAdmin, platformAudit } from '../../../../../admin';
import { findBackup } from '../../../../../backup-files';
import { HttpError, route } from '../../../../../../../shared/server/context';

type Ctx = { params: Promise<{ name: string }> };

/** Download one saved backup (platform admins only). The file stays locked: only the server's backup key opens it. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await apiSuperAdmin();
  const { name } = await params;
  const file = await findBackup(name);
  if (!file) throw new HttpError(404, 'This backup is no longer kept');
  const body = await downloadBackup(file.key);
  await platformAudit({ actorUserId: s.user.id, action: 'admin.backup_download', entity: 'ops_run', meta: { name } });
  return new Response(new Uint8Array(body), {
    headers: { 'content-type': 'application/octet-stream', 'content-length': String(body.length), 'content-disposition': `attachment; filename="backup-${name}"`, 'cache-control': 'no-store' },
  });
});
