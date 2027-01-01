import { cookies } from 'next/headers';
import { z } from 'zod';
import { route } from '../../../../../../../shared/server/context';
import { COOKIE, COOKIE_SECONDS, startConnect } from '../../../../../kanakku';
import { apiOwner } from '../../../../../owner';

/** User login: start connecting Kanakku; answers the address to send the browser to. */
export const POST = route(async (req: Request) => {
  const o = await apiOwner('manage_settings');
  const { back } = z.object({ back: z.enum(['settings', 'start']).default('settings') }).parse(await req.json().catch(() => ({})));
  const { url, cookie } = startConnect(o, back);
  // Lax: it has to come along when Kanakku sends the browser back.
  (await cookies()).set(COOKIE, cookie, { httpOnly: true, sameSite: 'lax', secure: (process.env.APP_URL ?? '').startsWith('https:'), path: '/api/my/kanakku', maxAge: COOKIE_SECONDS });
  return Response.json({ url });
});
