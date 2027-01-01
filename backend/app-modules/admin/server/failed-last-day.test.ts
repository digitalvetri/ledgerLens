import { expect, it } from 'vitest';
import { failedLastDay, queue, redis } from '@ledgerlens/server';

it('counts only failures of the last 24 hours', async () => {
  const q = queue('export');
  const c = redis();
  const before = await failedLastDay('export');
  await c.zadd(q.toKey('failed'), Date.now() - 1000, 'test-new', Date.now() - 2 * 86_400_000, 'test-old');
  expect(await failedLastDay('export')).toBe(before + 1);
  await c.zrem(q.toKey('failed'), 'test-new', 'test-old');
});
