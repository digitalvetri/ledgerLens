import { toNextJsHandler } from 'better-auth/next-js';
import { rateLimit } from '@ledgerlens/server';
import { platformAdminExists } from '../../../../approval';
import { auth } from '../../../../auth';
import { lookupInvite } from '../../../../invite';

const h = toNextJsHandler(auth);
export const GET = h.GET;

/** Adds the per-(IP+email) dimension of the §15 login limit (5/min) on top of Better Auth's per-IP rule. */
export async function POST(req: Request) {
  const url = new URL(req.url);
  if (url.pathname.endsWith('/sign-in/email')) {
    const body = (await req.clone().json().catch(() => ({}))) as { email?: string };
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local';
    const ok = await rateLimit(`login:${ip}:${(body.email ?? '').toLowerCase()}`, 5, 60);
    if (!ok) return Response.json({ message: 'Too many attempts. Try again in a minute.' }, { status: 429 });
  }
  // Company accounts are made in Admin. Here only an invited member (or the very first admin) registers directly;
  // everyone else signs up as a User (/api/user-sign-up).
  if (/\/sign-up(\/|$)/.test(url.pathname)) {
    const body = (await req.clone().json().catch(() => ({}))) as { email?: string; callbackURL?: string };
    const token = /^\/invite\/([^/?#]+)$/.exec(String(body.callbackURL ?? ''))?.[1];
    const inv = token ? await lookupInvite(token) : null;
    const invited = !!inv && inv.invite_email.toLowerCase() === String(body.email ?? '').toLowerCase();
    if (!invited && (await platformAdminExists())) return Response.json({ message: 'Company accounts are created by the administrator.' }, { status: 403 });
  }
  return h.POST(req);
}
