import { z } from 'zod';
import { logger } from '@ledgerlens/server';
import { databaseHealth, enqueueDbOp } from '@ledgerlens/server/db-health';
import { apiSuperAdmin, platformAudit } from '../../../../admin';
import { route } from '../../../../../../shared/server/context';

/** Database health status (platform admins only). Same data as the "Database health" section on /admin/system. */
export const GET = route(async () => {
  await apiSuperAdmin();
  return Response.json(await databaseHealth(), { headers: { 'cache-control': 'no-store' } });
});

/** Run a backup / data health check / restore test now: { kind: 'backup' | 'health_check' | 'restore_test' }. */
export const POST = route(async (req: Request) => {
  const s = await apiSuperAdmin();
  const { kind } = z.object({ kind: z.enum(['backup', 'health_check', 'restore_test']) }).parse(await req.json());
  const { jobId } = await enqueueDbOp(kind, s.user.email);
  await platformAudit({ actorUserId: s.user.id, action: `db_ops.${kind}`, entity: 'ops_run', meta: { jobId } });
  logger.info({ admin: s.user.email, kind, jobId }, 'db-ops queued by platform admin');
  return Response.json({ ok: true, jobId }, { status: 202 });
});
