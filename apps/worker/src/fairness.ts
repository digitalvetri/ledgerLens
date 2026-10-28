import { DelayedError, type Job } from 'bullmq';
import { redis } from '@ledgerlens/server';

/**
 * Per-firm fairness (§8.1). BullMQ OSS has no group keys (a Pro feature), so we cap concurrent extractions
 * per firm with a Redis counter; over-cap jobs are re-delayed briefly instead of blocking other firms.
 */
export async function withFirmSlot<T>(job: Job, token: string | undefined, firmId: string, max: number, fn: () => Promise<T>): Promise<T> {
  const key = `ll:inflight:${job.queueName}:${firmId}`;
  const n = await redis().incr(key);
  await redis().expire(key, 600);
  if (n > max) {
    await redis().decr(key);
    await job.moveToDelayed(Date.now() + 250 + Math.random() * 500, token);
    throw new DelayedError();
  }
  try {
    return await fn();
  } finally {
    await redis().decr(key);
  }
}
