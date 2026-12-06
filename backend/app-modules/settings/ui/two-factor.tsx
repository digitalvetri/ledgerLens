'use client';
import * as React from 'react';
import QRCode from 'qrcode';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, Field, Input, useToast } from '@ledgerlens/ui';
import { authClient } from '../../auth/ui/auth-client';

/** TOTP 2FA via Better Auth: password → QR (otpauth URI) → verify code → backup codes. */
export function TwoFactorSetup({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [stage, setStage] = React.useState<'idle' | 'qr' | 'done'>('idle');
  const [qr, setQr] = React.useState<string | null>(null);
  const [codes, setCodes] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);

  async function start(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    const password = String(new FormData(e.currentTarget).get('password'));
    const r = enabled ? await authClient.twoFactor.disable({ password }) : await authClient.twoFactor.enable({ password });
    setBusy(false);
    if (r.error) return toast({ text: r.error.message ?? 'Failed' });
    if (enabled) {
      toast({ text: 'Two-factor authentication turned off' });
      return router.refresh();
    }
    const data = r.data as { totpURI: string; backupCodes: string[] };
    setQr(await QRCode.toDataURL(data.totpURI, { margin: 1, width: 220 }));
    setCodes(data.backupCodes);
    setStage('qr');
  }
  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code')).replace(/\s/g, '');
    const r = await authClient.twoFactor.verifyTotp({ code });
    if (r.error) return toast({ text: 'Code did not match' });
    setStage('done');
    router.refresh();
  }
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-[18px] font-semibold">Two-factor authentication</h2>
        <Badge tone={enabled || stage === 'done' ? 'ok' : 'neutral'}>{enabled || stage === 'done' ? 'On' : 'Off'}</Badge>
      </div>
      {stage === 'idle' ? (
        <form onSubmit={start} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field label="Confirm your password" htmlFor="pw"><Input id="pw" name="password" type="password" required autoComplete="current-password" /></Field>
          <Button type="submit" variant={enabled ? 'danger' : 'primary'} loading={busy}>{enabled ? 'Turn off' : 'Set up authenticator app'}</Button>
        </form>
      ) : stage === 'qr' ? (
        <div className="grid gap-5 sm:grid-cols-[220px_1fr]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {qr ? <img src={qr} alt="Authenticator QR code" className="rounded border border-line bg-white p-2" /> : null}
          <form onSubmit={verify} className="flex flex-col gap-3">
            <p className="text-sm text-text-2">Scan with Google Authenticator, 1Password or similar, then enter the 6-digit code.</p>
            <Field label="Code" htmlFor="code"><Input id="code" name="code" inputMode="numeric" className="num w-40 tracking-[0.3em]" required /></Field>
            <details className="text-[13px] text-text-2">
              <summary className="cursor-pointer">Backup codes (store safely)</summary>
              <pre className="num mt-2 grid grid-cols-2 gap-1 rounded bg-surface-2 p-3">{codes.join('\n')}</pre>
            </details>
            <Button type="submit" variant="primary" className="self-start">Verify & turn on</Button>
          </form>
        </div>
      ) : (
        <p className="text-sm text-ok">Two-factor authentication is on.</p>
      )}
    </Card>
  );
}
