'use client';
import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Building2, User } from 'lucide-react';
import { Button, Card, Field, Input } from '@ledgerlens/ui';
import { authClient } from './auth-client';
import { safeNext } from '@ledgerlens/core/safe-next';

function Shell({ title, sub, children, foot }: { title: string; sub?: React.ReactNode; children: React.ReactNode; foot?: React.ReactNode }) {
  return (
    <>
      <Card className="p-6 sm:p-8">
        <h1 className="text-2xl font-semibold leading-tight">{title}</h1>
        {sub ? <p className="mt-2 text-[15px] text-text-2">{sub}</p> : null}
        <div className="mt-6">{children}</div>
      </Card>
      {foot ? <p className="mt-4 text-center text-sm text-text-2">{foot}</p> : null}
    </>
  );
}

function GoogleButton({ next, enabled }: { next: string; enabled: boolean }) {
  if (!enabled) return null;
  return (
    <>
      <Button type="button" variant="secondary" className="w-full" onClick={() => authClient.signIn.social({ provider: 'google', callbackURL: next })}>
        Continue with Google
      </Button>
      <div className="my-5 flex items-center gap-3 text-[12px] text-text-3">
        <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
      </div>
    </>
  );
}

const withParams = (path: string, p: Record<string, string | null>) => {
  const q = new URLSearchParams(Object.entries(p).filter((x): x is [string, string] => !!x[1])).toString();
  return q ? `${path}?${q}` : path;
};

/** After a User sign-in the server decides (/signed-in): the platform admin opens User login in the admin console, everyone else their own page. */
const afterSignIn = (as: string | null, next: string | null) => (as === 'user' ? withParams('/signed-in', { next }) : safeNext(next));

/** The first question on the sign-in page. */
function ChooseLogin({ next }: { next: string | null }) {
  const options = [
    { as: 'company', label: 'Company', Icon: Building2 },
    { as: 'user', label: 'User', Icon: User },
  ];
  return (
    <Shell title="Sign in" sub="Who is signing in?">
      <div className="grid grid-cols-2 gap-3">
        {options.map(({ as, label, Icon }) => (
          <Link key={as} href={withParams('/sign-in', { as, next })} className="flex flex-col items-center gap-3 rounded-[var(--radius-sm)] border border-line px-4 py-6 font-medium hover:border-line-strong hover:bg-surface-2">
            <Icon size={24} strokeWidth={1.5} aria-hidden /> {label}
          </Link>
        ))}
      </div>
    </Shell>
  );
}

export function SignInForm({ google }: { google: boolean }) {
  const params = useSearchParams();
  const as = params.get('as');
  if (as !== 'company' && as !== 'user') return <ChooseLogin next={params.get('next')} />;
  return <PasswordForm key={as} as={as} google={google} />;
}

function PasswordForm({ as, google }: { as: 'company' | 'user'; google: boolean }) {
  const params = useSearchParams();
  const next = afterSignIn(as, params.get('next'));
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    const email = String(f.get('email'));
    const r = await authClient.signIn.email({ email, password: String(f.get('password')), callbackURL: next });
    setBusy(false);
    if (r.error) setErr(r.error.status === 429 ? 'Too many attempts. Try again in a minute.' : (r.error.message ?? 'Sign-in failed'));
    else if (!(r.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) window.location.href = next;
  }
  return (
    <Shell
      title={as === 'user' ? 'User sign in' : 'Company sign in'}
      sub="Welcome back. Your ledgers are where you left them."
      foot={
        <>
          {as === 'user' ? <>New here? <Link className="font-medium text-text underline underline-offset-2" href="/sign-up">Create an account</Link> · </> : null}
          <Link className="underline underline-offset-2" href={withParams('/sign-in', { next: params.get('next') })}>{as === 'user' ? 'Not a user? Go back' : 'Not a company? Go back'}</Link>
        </>
      }
    >
      <GoogleButton next={next} enabled={google} />
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field label={as === 'user' ? 'Email' : 'Work email'} htmlFor="email">
          <Input id="email" name="email" type="email" autoComplete="email" required />
        </Field>
        <Field label="Password" htmlFor="password" hint={<Link className="underline underline-offset-2" href="/forgot-password">Forgot password?</Link>}>
          <Input id="password" name="password" type="password" autoComplete="current-password" required />
        </Field>
        {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
        <Button type="submit" variant="primary" loading={busy} className="w-full">
          Sign in
        </Button>
      </form>
    </Shell>
  );
}

/** A User creates their own account; an invited company member registers here too (from the invite link). */
export function SignUpForm() {
  const params = useSearchParams();
  const wanted = params.get('next') ? safeNext(params.get('next')) : '';
  const invite = wanted.startsWith('/invite/') ? wanted : null;
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    let problem: string | null = null;
    try {
      if (invite) {
        const r = await authClient.signUp.email({ name: f.name!, email: f.email!, password: f.password!, callbackURL: invite });
        if (r.error) problem = r.error.message ?? 'Sign-up failed';
      } else {
        const r = await fetch('/api/user-sign-up', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(f) });
        if (!r.ok) problem = ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? 'Sign-up failed';
      }
    } catch {
      problem = 'Could not reach the server. Try again.';
    }
    setBusy(false);
    if (problem) setErr(problem);
    else window.location.href = invite ?? '/my';
  }
  return (
    <Shell title="Create your account" sub="Set up takes under five minutes." foot={<>Already have an account? <Link className="font-medium text-text underline underline-offset-2" href={invite ? withParams('/sign-in', { as: 'company', next: invite }) : '/sign-in?as=user'}>Sign in</Link></>}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Your name" htmlFor="name">
          <Input id="name" name="name" autoComplete="name" minLength={2} required />
        </Field>
        {invite ? null : (
          <Field label="Business name" htmlFor="businessName">
            <Input id="businessName" name="businessName" autoComplete="organization" minLength={2} required />
          </Field>
        )}
        <Field label={invite ? 'Work email' : 'Email'} htmlFor="email">
          <Input id="email" name="email" type="email" autoComplete="email" required />
        </Field>
        <Field label="Password" htmlFor="password" hint="At least 10 characters.">
          <Input id="password" name="password" type="password" minLength={10} autoComplete="new-password" required />
        </Field>
        {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
        <Button type="submit" variant="accent" loading={busy} className="w-full">
          Create account
        </Button>
        <p className="text-[12px] leading-relaxed text-text-3">
          By continuing you agree to the <Link className="underline" href="/terms">Terms</Link> and <Link className="underline" href="/privacy">Privacy Policy</Link>.
        </p>
      </form>
    </Shell>
  );
}

export function TwoFactorForm() {
  const params = useSearchParams();
  const next = afterSignIn(params.get('as'), params.get('next'));
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    const code = String(new FormData(e.currentTarget).get('code')).replace(/\s/g, '');
    const r = await authClient.twoFactor.verifyTotp({ code, trustDevice: true });
    setBusy(false);
    if (r.error) setErr('That code did not match. Try the latest code from your app.');
    else window.location.href = next;
  }
  return (
    <Shell title="Two-factor authentication" sub="Enter the 6-digit code from your authenticator app.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Code" htmlFor="code">
          <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" className="num text-lg tracking-[0.3em]" autoFocus required />
        </Field>
        {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
        <Button type="submit" variant="primary" loading={busy} className="w-full">Verify</Button>
      </form>
    </Shell>
  );
}

export function ForgotForm() {
  const [sent, setSent] = React.useState(false);
  return (
    <Shell title="Reset password" sub="We'll email you a link to choose a new password." foot={<Link className="underline underline-offset-2" href="/sign-in">Back to sign in</Link>}>
      {sent ? (
        <p role="status" className="rounded-[var(--radius-sm)] bg-ok-tint px-3 py-3 text-sm text-ok">If that email has an account, a reset link is on its way.</p>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const email = String(new FormData(e.currentTarget).get('email'));
            await authClient.requestPasswordReset({ email, redirectTo: '/reset-password' });
            setSent(true);
          }}
        >
          <Field label="Work email" htmlFor="email">
            <Input id="email" name="email" type="email" required />
          </Field>
          <Button type="submit" variant="primary" className="w-full">Send reset link</Button>
        </form>
      )}
    </Shell>
  );
}

export function ResetForm() {
  const params = useSearchParams();
  const [err, setErr] = React.useState<string | null>(null);
  return (
    <Shell title="Choose a new password">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const pw = String(new FormData(e.currentTarget).get('password'));
          const r = await authClient.resetPassword({ newPassword: pw, token: params.get('token') ?? '' });
          if (r.error) setErr(r.error.message ?? 'Reset failed');
          else window.location.href = '/sign-in';
        }}
      >
        <Field label="New password" htmlFor="password" hint="At least 10 characters.">
          <Input id="password" name="password" type="password" minLength={10} required />
        </Field>
        {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
        <Button type="submit" variant="primary" className="w-full">Save password</Button>
      </form>
    </Shell>
  );
}
