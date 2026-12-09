import { verify } from '@node-rs/argon2';
import { cookies, headers } from 'next/headers';
import { rateLimit } from '@ledgerlens/server';
import { hashShareToken } from '@ledgerlens/server';
import { pinCookie, resolveShare } from '../../../../share-access';

/** PIN check: 5 attempts per 15 minutes per token + IP, then locked. Answers only ok / wrong / locked. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const l = await resolveShare(token);
  if (!l || !l.pinHash) return Response.json({ ok: false, reason: 'inactive' }, { status: 404 });
  const h = await headers();
  const ip = (h.get('x-forwarded-for') ?? '').split(',')[0]!.trim() || h.get('x-real-ip') || 'local';
  const key = `share-pin:${hashShareToken(token).slice(0, 16)}:${ip}`;
  if (!(await rateLimit(key, 5, 15 * 60))) return Response.json({ ok: false, reason: 'locked' }, { status: 429 });
  const { pin } = ((await req.json().catch(() => ({}))) ?? {}) as { pin?: string };
  if (!pin || !/^\d{4}$/.test(pin) || !(await verify(l.pinHash, pin))) return Response.json({ ok: false, reason: 'wrong' }, { status: 401 });
  (await cookies()).set(pinCookie(l));
  return Response.json({ ok: true });
}
