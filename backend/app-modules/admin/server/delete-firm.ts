import 'server-only';
import { DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { system } from '@ledgerlens/db';
import { s3 } from '@ledgerlens/server';

/** Deletes a firm, its data and its stored files for good. Returns how many files went. The caller checks who asks. */
export async function deleteFirmAndFiles(id: string): Promise<number> {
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
  return removed;
}
