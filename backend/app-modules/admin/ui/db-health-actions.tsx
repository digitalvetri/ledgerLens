'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

type Kind = 'backup' | 'health_check';

export function DbHealthActions() {
  const router = useRouter();
  const [busy, setBusy] = React.useState<Kind | null>(null);
  const [msg, setMsg] = React.useState<{ ok: boolean; text: string } | null>(null);

  async function run(kind: Kind) {
    setBusy(kind);
    setMsg(null);
    try {
      await api('/api/admin/db-ops', { json: { kind } });
      setMsg({ ok: true, text: kind === 'backup' ? 'Backup started. It usually takes under a minute — this page will refresh.' : 'Data check started. This page will refresh with the result.' });
      setTimeout(() => router.refresh(), 8000);
      setTimeout(() => router.refresh(), 30000);
    } catch (e) {
      setMsg({ ok: false, text: `Could not start: ${(e as Error).message}` });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-2 border-t border-line px-4 py-3 sm:flex-row sm:items-center">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => run('backup')} className="w-full sm:w-auto">
          {busy === 'backup' ? 'Starting…' : 'Run backup now'}
        </Button>
        <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => run('health_check')} className="w-full sm:w-auto">
          {busy === 'health_check' ? 'Starting…' : 'Run health check now'}
        </Button>
      </div>
      {msg ? (
        <p role="status" className={`text-[13px] sm:ml-2 ${msg.ok ? 'text-text-2' : 'text-bad'}`}>
          {msg.text}
        </p>
      ) : null}
    </div>
  );
}
