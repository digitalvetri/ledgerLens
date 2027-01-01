'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Link2 } from 'lucide-react';
import { Badge, Banner, Button, Card, Dialog, IconChip, useToast } from '@ledgerlens/ui';
import { api } from '../../shared/ui/fetch';
import { istDateTime } from '../../shared/ui/format';
import type { OwnerKanakku } from '../server/kanakku';
import { useFresh } from './fresh';

type State = NonNullable<OwnerKanakku>;
const RESULT: Record<string, { tone: 'info' | 'warn' | 'bad'; text: string }> = {
  connected: { tone: 'info', text: 'Kanakku is connected. Your data is being fetched.' },
  cancelled: { tone: 'warn', text: 'You cancelled, so Kanakku was not connected.' },
  again: { tone: 'warn', text: 'That did not finish. Press Connect Kanakku again.' },
  noanswer: { tone: 'bad', text: 'Kanakku did not answer. Press Connect Kanakku again in a minute.' },
};

/** What Kanakku's connection can do, shared by the Settings card and the first screen of a new login. */
export function useKanakku(initial: State) {
  const toast = useToast(), router = useRouter();
  const [k, setK] = React.useState<State>(initial);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => setK(initial), [initial]);
  const load = React.useCallback(() => { api<{ kanakku: State | null }>('/api/my/kanakku').then((r) => r.kanakku && setK(r.kanakku), () => undefined); }, []);
  useFresh(load);
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(null);
  };
  const connect = (back: 'settings' | 'start') => run('connect', async () => { window.location.assign((await api<{ url: string }>('/api/my/kanakku/connect', { json: { back } })).url); });
  const act = (action: string, done?: string) => run(action, async () => {
    const r = await api<{ note: string | null; kanakku: State | null }>('/api/my/kanakku', { json: { action } });
    if (r.kanakku) setK(r.kanakku);
    if (r.note || done) toast({ text: r.note ?? done! });
    // Disconnected: the page is opened anew, because it may now only show the Connect screen.
    if (r.kanakku?.status === 'disconnected') setTimeout(() => window.location.assign('/my/settings'), r.note ? 4000 : 0);
    else router.refresh();
  });
  return { k, busy, err, connect, act };
}

/** "Is this the right business?": the two GSTINs differ, and nothing is fetched until the user says. */
export function RightBusiness({ k, busy, act }: Pick<ReturnType<typeof useKanakku>, 'k' | 'busy' | 'act'>) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">Kanakku is for GSTIN <b className="num">{k.confirm?.theirs}</b> ({k.business}), your books are for GSTIN <b className="num">{k.confirm?.ours}</b>. Is this the right business?</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => act('right', 'Fetching your data')} loading={busy === 'right'} disabled={!!busy}>Yes, it is right</Button>
        <Button variant="ghost" onClick={() => act('wrong')} loading={busy === 'wrong'} disabled={!!busy}>No, disconnect</Button>
      </div>
    </div>
  );
}
export function ConnectResult({ result }: { result?: string }) {
  const r = result && Object.hasOwn(RESULT, result) ? RESULT[result] : undefined;
  return r ? <Banner tone={r.tone} className="mb-4">{r.text}</Banner> : null;
}

/** User login · Settings: connect Kanakku once; its invoices, payments, expenses and bills then come by themselves. */
export function KanakkuCard({ initial, result }: { initial: State; result?: string }) {
  const { k, busy, err, connect, act } = useKanakku(initial);
  const [asking, setAsking] = React.useState<null | 'disconnect' | 'everything'>(null);
  const on = k.status === 'active';
  return (
    <Card className="p-6">
      <div className="mb-4 flex items-center gap-3">
        <IconChip icon={<Link2 size={18} />} tone="indigo" />
        <div className="min-w-0 flex-1">
          <h2 className="text-[16px] font-semibold">Connect Kanakku</h2>
          <p className="text-[13px] text-text-3">Your invoices, payments, expenses and bills come into your books by themselves.</p>
        </div>
        {on ? <Badge tone="ok">Connected</Badge> : null}
      </div>
      <ConnectResult result={result} />
      {on ? (
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-text-3">Business</dt><dd className="min-w-0 break-words">{k.business}</dd>
            <dt className="text-text-3">Last fetched</dt><dd>{k.lastFetchedAt ? istDateTime(k.lastFetchedAt) : 'Not yet'}</dd>
            <dt className="text-text-3">WhatsApp</dt><dd>{k.whatsappConnected ? 'Connected in Kanakku' : 'Not connected in Kanakku'}</dd>
          </dl>
          {k.lastError ? <p role="status" className="text-sm text-warn">{k.lastError}</p> : null}
          {k.problems.length ? (
            <details className="text-sm">
              <summary className="cursor-pointer text-warn">{k.problems.length === 1 ? '1 thing' : `${k.problems.length} things`} could not be taken in</summary>
              <ul className="mt-2 list-disc pl-5 text-text-2">{k.problems.map((p, i) => <li key={i} className="break-words">{p}</li>)}</ul>
            </details>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={() => act('fetch', 'Getting your data. It shows here in a minute.')} loading={busy === 'fetch'} disabled={!!busy}>Get data now</Button>
            <Button variant="ghost" onClick={() => setAsking('everything')} disabled={!!busy}>Get everything again</Button>
            <Button variant="ghost" onClick={() => setAsking('disconnect')} disabled={!!busy}>Disconnect</Button>
          </div>
        </div>
      ) : k.confirm ? (
        <RightBusiness k={k} busy={busy} act={act} />
      ) : (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-text-2">{k.status === 'reconnect' ? 'Kanakku is disconnected. Reconnect to get new data.' : 'You allow it once in Kanakku. We only read your data and never change anything there.'}</p>
          <Button variant="primary" onClick={() => connect('settings')} loading={busy === 'connect'} disabled={!!busy}>{k.status === 'reconnect' ? 'Reconnect Kanakku' : 'Connect Kanakku'}</Button>
        </div>
      )}
      {err ? <p role="alert" className="mt-3 text-sm text-bad">{err}</p> : null}

      <Dialog open={asking === 'disconnect'} onOpenChange={() => setAsking(null)} title="Disconnect Kanakku?"
        footer={<><Button variant="ghost" onClick={() => setAsking(null)} disabled={!!busy}>Cancel</Button><Button variant="danger" onClick={() => act('disconnect').then(() => setAsking(null))} loading={busy === 'disconnect'} disabled={!!busy}>Disconnect</Button></>}>
        <p className="text-sm text-text-2">New data will not come until you connect again. What is already in your books stays.</p>
      </Dialog>
      <Dialog open={asking === 'everything'} onOpenChange={() => setAsking(null)} title="Get everything again?"
        footer={<><Button variant="ghost" onClick={() => setAsking(null)} disabled={!!busy}>Cancel</Button><Button variant="primary" onClick={() => act('everything', 'Getting everything again').then(() => setAsking(null))} loading={busy === 'everything'} disabled={!!busy}>Get everything again</Button></>}>
        <p className="text-sm text-text-2">Kanakku’s data that you deleted here comes back into your books. What is there now is not doubled.</p>
      </Dialog>
    </Card>
  );
}
