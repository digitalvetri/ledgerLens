import { apiFirm, route } from '../../../../context';
import { loadAppShell } from '../../../../app-shell';

export const dynamic = 'force-dynamic';

/** The Review number and the bell as they are now (the shell asks again after each change, without reloading the page). */
export const GET = route(async () => {
  const { review, notifications } = await loadAppShell(await apiFirm('read'));
  return Response.json({ review, notifications });
});
