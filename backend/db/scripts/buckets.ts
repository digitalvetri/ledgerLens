import { CreateBucketCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';

export async function ensureBuckets() {
  const s3 = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION,
    forcePathStyle: true,
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY!, secretAccessKey: process.env.S3_SECRET_KEY! },
  });
  for (const b of [process.env.S3_BUCKET!, process.env.BACKUP_BUCKET || `${process.env.S3_BUCKET}-backups`]) {
    try {
      await s3.send(new HeadBucketCommand({ Bucket: b }));
    } catch {
      await s3.send(new CreateBucketCommand({ Bucket: b }));
      console.log(`created bucket ${b}`);
    }
  }
  console.log('buckets ready');
}
