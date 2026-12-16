'use client';
import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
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

export function SignInForm({ google }: { google: boolean }) {
  const params = useSearchParams();
  const next = safeNext(params.get('next'));
  const [mode, setMode] = React.useState<'password' | 'magic'>('password');
  const [err, setErr] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    const email = String(f.get('email'));
    if (mode === 'magic') {
      const r = await authClient.signIn.magicLink({ email, callbackURL: next });
      setBusy(false);
      if (r.error) setErr(r.error.message ?? 'Could not send link');
      else setSent(true);
      return;
    }
    const r = await authClient.signIn.email({ email, password: String(f.get('password')), callbackURL: next });
    setBusy(false);
    if (r.error) setErr(r.error.status === 429 ? 'Too many attempts. Try again in a minute.' : r.error.code === 'EMAIL_NOT_VERIFIED' ? 'Confirm your email first. We have sent you a new link.' : (r.error.message ?? 'Sign-in failed'));
    else if (!(r.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) window.location.href = next;
  }
  return (
    <Shell
      title="Sign in"
      sub="Welcome back. Your ledgers are where you left them."
      foot={
        <>
          New to Capnero? <Link className="font-medium text-text underline underline-offset-2" href={`/sign-up${params.get('next') ? `?next=${encodeURIComponent(next)}` : ''}`}>Create an account</Link>
        </>
      }
    >
      <GoogleButton next={next} enabled={google} />
      {sent ? (
        <p role="status" className="rounded-[var(--radius-sm)] bg-ok-tint px-3 py-3 text-sm text-ok">Check your email for a sign-in link.</p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field label="Work email" htmlFor="email">
            <Input id="email" name="email" type="email" autoComplete="email" required />
          </Field>
          {mode === 'password' ? (
            <Field label="Password" htmlFor="password" hint={<Link className="underline underline-offset-2" href="/forgot-password">Forgot password?</Link>}>
              <Input id="password" name="password" type="password" autoComplete="current-password" required />
            </Field>
          ) : null}
          {err ? <p role="alert" className="text-sm text-bad">{err}</p> : null}
          <Button type="submit" variant="primary" loading={busy} className="w-full">
            {mode === 'password' ? 'Sign in' : 'Email me a sign-in link'}
          </Button>
          <button type="button" className="h-10 text-sm text-text-2 underline underline-offset-2" onClick={() => setMode(mode === 'password' ? 'magic' : 'password')}>
            {mode === 'password' ? 'Use a magic link instead' : 'Use password instead'}
          </button>
        </form>
      )}
    </Shell>
  );
}

export function SignUpForm({ google }: { google: boolean }) {
  const params = useSearchParams();
  const next = params.get('next') ? safeNext(params.get('next')) : '/onboarding';
  const [err, setErr] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    const r = await authClient.signUp.email({ name: String(f.get('name')), email: String(f.get('email')), password: String(f.get('password')), callbackURL: next });
    setBusy(false);
    if (r.error) setErr(r.error.message ?? 'Sign-up failed');
    else setSent(true);
  }
  return (
    <Shell title="Create your account" sub="Set up takes under five minutes." foot={<>Already have an account? <Link className="font-medium text-text underline underline-offset-2" href="/sign-in">Sign in</Link></>}>
      {sent ? (
        <p role="status" className="rounded-[var(--radius-sm)] bg-ok-tint px-3 py-3 text-sm text-ok">Check your email and click the link to confirm your address.</p>
      ) : (
      <>
      <GoogleButton next={next} enabled={google} />
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Your name" htmlFor="name">
          <Input id="name" name="name" autoComplete="name" required />
        </Field>
        <Field label="Work email" htmlFor="email">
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
      </>
      )}
    </Shell>
  );
}

export function TwoFactorForm() {
  const params = useSearchParams();
  const next = safeNext(params.get('next'));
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
