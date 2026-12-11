import { loadSharedReport } from '@ledgerlens/modules/reports/server/shared-report-page';
import { LoginForm } from '@ledgerlens/modules/reports/ui/login-form';
import { PinForm } from '@ledgerlens/modules/reports/ui/pin-form';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your accounts', robots: { index: false, follow: false } };

function Message({ title, body }: { title: string; body: string }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-sm text-text-2">{body}</p>
    </main>
  );
}

/**
 * The client's live link. Read-only: after the client's username and password (or the link's PIN) it shows the client's Client dashboard from Data entry
 * (their own company only), always current. Turned off or replaced from Reports.
 */
export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = await loadSharedReport(token);
  if (r.state === 'inactive') return <Message title="This link is no longer active" body="Please ask your auditor for a new link." />;
  if (r.state === 'login') return <LoginForm token={token} />;
  if (r.state === 'pin') return <PinForm token={token} />;
  if (!r.ready) return <Message title="Your accounts are not ready yet" body="Your auditor is still preparing them. Please check again later." />;
  return <iframe src={`/c/${token}/dashboard`} title="Your accounts" className="fixed inset-0 h-dvh w-full border-0" />;
}
