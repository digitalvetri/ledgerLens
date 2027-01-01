'use client';
import * as React from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { Button } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';

const GIVE_UP_MS = 10 * 60_000;

/** Makes a readable Excel copy of one backup and downloads it when it is ready. */
export function ExcelButton({ name, label }: { name: string; label: string }) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const url = `/api/admin/backups/${name}/excel`;

  async function open() {
    setBusy(true);
    setError('');
    try {
      await api(url, { method: 'POST' });
      for (const end = Date.now() + GIVE_UP_MS; ; ) {
        await new Promise((r) => setTimeout(r, 1500));
        const { state } = await api<{ state: 'working' | 'ready' | 'failed' }>(`${url}?state=1`);
        if (state === 'ready') break;
        if (state === 'failed' || Date.now() > end) throw new Error('The Excel file could not be made. Try again.');
      }
      const a = document.createElement('a');
      a.href = url;
      a.download = '';
      a.click();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button size="sm" variant="secondary" loading={busy} onClick={open} aria-label={`View backup of ${label} in Excel`}>
        {busy ? 'Making the Excel…' : <><FileSpreadsheet size={16} aria-hidden /> View in Excel</>}
      </Button>
      {error ? <p role="alert" className="order-last basis-full text-[13px] text-bad">{error}</p> : null}
    </>
  );
}
