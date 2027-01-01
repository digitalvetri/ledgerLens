import { cookies } from 'next/headers';
import { route } from '../../../../../../../shared/server/context';
import { backTo, COOKIE, finishConnect } from '../../../../../kanakku';
import { apiOwner } from '../../../../../owner';

/** User login: back from Kanakku with a one-time code (or a Cancel), then on to the page it was started from. */
export const GET = route(async (req: Request) => {
  const jar = await cookies(), cookie = jar.get(COOKIE)?.value ?? null, page = backTo(cookie);
  let result = 'again';
  try {
    result = await finishConnect(await apiOwner('manage_settings'), new URL(req.url).searchParams, cookie);
  } catch (e) {
    // Signed out meanwhile: the page asks to sign in, and says to press Connect again.
    if (![401, 403, 404].includes((e as { status?: number }).status ?? 0)) throw e;
  }
  jar.set(COOKIE, '', { path: '/api/my/kanakku', maxAge: 0 });
  return new Response(null, { status: 303, headers: { location: `${(process.env.APP_URL ?? '').replace(/\/+$/, '')}${page}?kanakku=${result}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
});
