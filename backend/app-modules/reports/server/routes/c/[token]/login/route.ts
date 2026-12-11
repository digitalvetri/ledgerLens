import { cookies, headers } from 'next/headers';
import { withFirm } from '@ledgerlens/db';
import { hashShareToken, rateLimit } from '@ledgerlens/server';
import { checkPortalLogin } from '../../../../portal-login';
import { loginCookie, resolveShare } from '../../../../share-access';

/** Client sign-in on a report link: 5 tries per 15 minutes per link + IP (30 per link). Answers only ok / wrong / locked. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const l = await resolveShare(token);
  const cookie = l ? await loginCookie(l) : null;
  if (!l || !cookie) return Response.json({ ok: false, reason: 'inactive' }, { status: 404 });
  const h = await headers();
  const ip = (h.get('x-forwarded-for') ?? '').split(',')[0]!.trim() || h.get('x-real-ip') || 'local';
  const key = `share-login:${hashShareToken(token).slice(0, 16)}`;
  if (!(await rateLimit(`${key}:${ip}`, 5, 15 * 60)) || !(await rateLimit(key, 30, 15 * 60))) return Response.json({ ok: false, reason: 'locked' }, { status: 429 });
  const b = ((await req.json().catch(() => ({}))) ?? {}) as { username?: unknown; password?: unknown };
  const { username, password } = b;
  if (typeof username !== 'string' || typeof password !== 'string' || !(await withFirm(l.firmId, (tx) => checkPortalLogin(tx, l.firmId, l.clientId, username, password)))) {
    return Response.json({ ok: false, reason: 'wrong' }, { status: 401 });
  }
  (await cookies()).set(cookie);
  return Response.json({ ok: true });
}
