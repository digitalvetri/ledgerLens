import { appDb, sql } from '@ledgerlens/db';
import { redis } from '@ledgerlens/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  const checks: Record<string, string> = {};
  try {
    await appDb().execute(sql`select 1`);
    checks.db = 'ok';
  } catch {
    checks.db = 'fail';
  }
  try {
    checks.redis = (await redis().ping()) === 'PONG' ? 'ok' : 'fail';
  } catch {
    checks.redis = 'fail';
  }
  const ok = Object.values(checks).every((v) => v === 'ok');
  return Response.json({ ok, checks, version: process.env.APP_VERSION ?? 'dev' }, { status: ok ? 200 : 503 });
}
