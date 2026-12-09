import { z } from 'zod';
import { eq, firms, system, withFirm } from '@ledgerlens/db';
import { s3 } from '@ledgerlens/server';
import { DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { apiSuperAdmin, platformAudit } from '../../../../../admin';
import { HttpError, route } from '../../../../../../../shared/server/context';

type Ctx = { params: Promise<{ id: string }> };

/** Rename / licence status (platform admin). */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const s = await apiSuperAdmin();
  const b = z.object({ name: z.string().trim().min(2).max(120).optional(), status: z.enum(['active', 'suspended']).optional() }).parse(await req.json());
  if (!(await system.firmExists(id))) throw new HttpError(404, 'firm not found');
  if (b.name) await withFirm(id, (tx) => tx.update(firms).set({ name: b.name }).where(eq(firms.id, id)));
  if (b.status) await system.adminSetFirmStatus(id, b.status);
  await platformAudit({ actorUserId: s.user.id, action: b.status ? `admin.licence_${b.status}` : 'admin.firm_update', entity: 'firm', entityId: id, meta: b });
  return Response.json({ ok: true });
});

/** Permanently delete a firm, its data and stored files. Requires the exact firm name as confirmation. */
export const DELETE = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const s = await apiSuperAdmin();
  const { confirmName } = z.object({ confirmName: z.string() }).parse(await req.json());
  const [f] = await withFirm(id, (tx) => tx.select({ name: firms.name }).from(firms).where(eq(firms.id, id)));
  if (!f) throw new HttpError(404, 'firm not found');
  if (confirmName.trim() !== f.name) throw new HttpError(400, 'Type the firm name exactly to confirm');
  // Stored screenshots, statements and exports live under `${firmId}/` in the bucket.
  let token: string | undefined;
  let removed = 0;
  do {
    const list = await s3().send(new ListObjectsV2Command({ Bucket: process.env.S3_BUCKET, Prefix: `${id}/`, ContinuationToken: token }));
    const objs = (list.Contents ?? []).map((o) => ({ Key: o.Key! }));
    if (objs.length) await s3().send(new DeleteObjectsCommand({ Bucket: process.env.S3_BUCKET, Delete: { Objects: objs } }));
    removed += objs.length;
    token = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (token);
  await system.adminDeleteFirm(id);
  await platformAudit({ actorUserId: s.user.id, action: 'admin.firm_delete', entity: 'firm', entityId: id, meta: { name: f.name, objectsRemoved: removed } });
  return Response.json({ ok: true, objectsRemoved: removed });
});
