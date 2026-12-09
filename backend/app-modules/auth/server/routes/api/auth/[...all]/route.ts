import { toNextJsHandler } from 'better-auth/next-js';
import { rateLimit } from '@ledgerlens/server';
import { auth } from '../../../../auth';

const h = toNextJsHandler(auth);
export const GET = h.GET;

/** Adds the per-(IP+email) dimension of the §15 login limit (5/min) on top of Better Auth's per-IP rule. */
export async function POST(req: Request) {
  const url = new URL(req.url);
  if (url.pathname.endsWith('/sign-in/email') || url.pathname.endsWith('/sign-in/magic-link')) {
    const body = (await req.clone().json().catch(() => ({}))) as { email?: string };
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local';
    const ok = await rateLimit(`login:${ip}:${(body.email ?? '').toLowerCase()}`, 5, 60);
    if (!ok) return Response.json({ message: 'Too many attempts. Try again in a minute.' }, { status: 429 });
  }
  return h.POST(req);
}
