import * as Sentry from '@sentry/nextjs';
import { apiSuperAdmin } from '../../../../admin';
import { route } from '../../../../../../shared/server/context';

/** Gate 9.5: raises a test error and returns the Sentry event id (super-admin only). */
export const POST = route(async () => {
  const s = await apiSuperAdmin();
  if (!process.env.SENTRY_DSN) return Response.json({ error: 'SENTRY_DSN is not configured' }, { status: 412 });
  const eventId = Sentry.captureException(new Error(`LedgerLens Sentry test (${s.user.email}) ${new Date().toISOString()}`));
  await Sentry.flush(3000);
  return Response.json({ eventId });
});
