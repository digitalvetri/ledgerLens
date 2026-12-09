import { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'node:stream';

const g = globalThis as unknown as { __llS3?: S3Client };
export function s3(): S3Client {
  g.__llS3 ??= new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'auto',
    forcePathStyle: true,
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY ?? '', secretAccessKey: process.env.S3_SECRET_KEY ?? '' },
  });
  return g.__llS3;
}
const bucket = () => process.env.S3_BUCKET ?? 'ledgerlens';

/** Every object key is prefixed by firm id — the key itself is never shown to users. */
export const keys = {
  capture: (firmId: string, clientId: string | null, d: Date, captureId: string, ext: string) =>
    `${firmId}/${clientId ?? 'unassigned'}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${captureId}.${ext}`,
  original: (firmId: string, clientId: string | null, d: Date, captureId: string, ext: string) =>
    `${firmId}/${clientId ?? 'unassigned'}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${captureId}.orig.${ext}`,
  export: (firmId: string, exportId: string, fileName: string) => `${firmId}/exports/${exportId}/${fileName}`,
  statement: (firmId: string, statementId: string, fileName: string) => `${firmId}/statements/${statementId}/${fileName}`,
  document: (firmId: string, clientId: string, documentId: string, fileName: string) => `${firmId}/${clientId}/documents/${documentId}/${fileName.replace(/[^\w.-]/g, '_').slice(-120) || 'file'}`,
};

export async function putObject(key: string, body: Buffer, contentType: string) {
  await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body, ContentType: contentType }));
}

/** Streams a body of unknown length (multipart) — used for export ZIPs so memory stays flat. */
export async function putStream(key: string, body: Readable, contentType: string) {
  await new Upload({ client: s3(), params: { Bucket: bucket(), Key: key, Body: body, ContentType: contentType }, queueSize: 2, partSize: 8 * 1024 * 1024 }).done();
}

export async function getObject(key: string): Promise<Buffer> {
  const r = await s3().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
  return Buffer.from(await r.Body!.transformToByteArray());
}

export async function headObject(key: string) {
  try {
    return await s3().send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
  } catch {
    return null;
  }
}

/** Short-lived signed URL (default 5 min, §15). Call only after a permission check. */
export async function signedUrl(key: string, opts: { expiresIn?: number; downloadName?: string } = {}) {
  return getSignedUrl(
    s3(),
    new GetObjectCommand({
      Bucket: bucket(),
      Key: key,
      ResponseContentDisposition: opts.downloadName ? `attachment; filename="${opts.downloadName}"` : undefined,
    }),
    { expiresIn: opts.expiresIn ?? 300 },
  );
}

export async function deleteObjects(keysToDelete: string[]) {
  for (let i = 0; i < keysToDelete.length; i += 1000) {
    const chunk = keysToDelete.slice(i, i + 1000);
    if (chunk.length) await s3().send(new DeleteObjectsCommand({ Bucket: bucket(), Delete: { Objects: chunk.map((Key) => ({ Key })) } }));
  }
}

export async function countObjects(prefix: string, b = bucket()): Promise<number> {
  let n = 0;
  let token: string | undefined;
  do {
    const r = await s3().send(new ListObjectsV2Command({ Bucket: b, Prefix: prefix, ContinuationToken: token }));
    n += r.KeyCount ?? 0;
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return n;
}

/**
 * Serve an object through the app (after the caller's permission check). Used when storage is on a private network
 * (default). With S3_PUBLIC_REDIRECT=true (e.g. public R2), callers redirect to a 5-minute signed URL instead.
 */
export async function objectResponse(key: string, opts: { downloadName?: string; contentType?: string } = {}): Promise<Response> {
  if (process.env.S3_PUBLIC_REDIRECT === 'true') return Response.redirect(await signedUrl(key, { expiresIn: 300, downloadName: opts.downloadName }), 302);
  const r = await s3().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
  const headers = new Headers({
    'content-type': opts.contentType ?? r.ContentType ?? 'application/octet-stream',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  });
  if (r.ContentLength != null) headers.set('content-length', String(r.ContentLength));
  if (opts.downloadName) headers.set('content-disposition', `attachment; filename="${opts.downloadName.replace(/"/g, '')}"`);
  return new Response(r.Body!.transformToWebStream(), { status: 200, headers });
}
