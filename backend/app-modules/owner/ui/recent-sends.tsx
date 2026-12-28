'use client';
import * as React from 'react';
import { Eye, Trash2 } from 'lucide-react';
import { Badge, Button, ButtonLink, Card, Sheet } from '@ledgerlens/ui';
import { istDate, istTime } from '../../shared/ui/format';
import { api } from '../../shared/ui/fetch';
import { ConfirmDelete } from './confirm-delete';
import { useFresh } from './fresh';

type Item = { id: string; at: string; what: string; status: string; failed: boolean; error: string | null; file: string | null; isPhoto: boolean; note: string | null };

const tone = (i: Item) => (i.failed ? 'bad' : i.status === 'Done' || i.status === 'Saved' || i.status === 'Opening balance saved' || i.status === 'Bank statement' ? 'ok' : i.status === 'No money in it' ? 'neutral' : 'warn');

/** The latest things the user sent (everything with `all`), with a plain status. Refreshes while anything is still being read. */
export function RecentSends({ refreshKey = 0, canDelete = false, all = false, onCount }: { refreshKey?: number; canDelete?: boolean; all?: boolean; onCount?: (n: number) => void }) {
  const [gone, setGone] = React.useState<Item | null>(null);
  const [seen, setSeen] = React.useState<Item | null>(null);
  const [again, setAgain] = React.useState(0);
  const [items, setItems] = React.useState<Item[] | null>(null);
  useFresh(() => setAgain((n) => n + 1));
  const count = items?.length ?? 0;
  React.useEffect(() => onCount?.(count), [count, onCount]);
  React.useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const r = await api<{ items: Item[] }>(`/api/my/sends${all ? '?all=1' : ''}`);
        if (stop) return;
        setItems(r.items);
        if (r.items.some((i) => i.status === 'Waiting' || i.status === 'Reading')) timer = setTimeout(load, 4000);
      } catch {
        // (A refresh that fails keeps the list on screen.)
        if (!stop) setItems((l) => l ?? []);
      }
    };
    void load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [refreshKey, again, all]);
  if (!items) return <Card className="p-4 text-sm text-text-3">Loading…</Card>;
  if (!items.length) return <Card className="p-4 text-sm text-text-3">Nothing sent yet.</Card>;
  return (
    <Card className="divide-y divide-line">
      {items.map((i) => (
        <div key={i.id} className="flex items-start gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">{i.what || '—'}</p>
            <p className="num text-[12px] text-text-3">{istDate(i.at)} · {istTime(i.at)}{i.failed && i.error ? ` · ${i.error}` : i.note ? ` · ${i.note}` : ''}</p>
          </div>
          <Badge tone={tone(i)}>{i.status}</Badge>
          {i.file ? (i.isPhoto
            ? <Button variant="ghost" size="sm" aria-label={`View ${i.what || 'this'}`} title="View" onClick={() => setSeen(i)}><Eye size={15} /> <span className="hidden sm:inline">View</span></Button>
            : <ButtonLink href={i.file} target="_blank" rel="noreferrer" variant="ghost" size="sm" aria-label={`View ${i.what || 'this'}`} title="View"><Eye size={15} /> <span className="hidden sm:inline">View</span></ButtonLink>) : null}
          {canDelete ? <Button variant="ghost" size="sm" aria-label={`Delete ${i.what || 'this'}`} title="Delete" onClick={() => setGone(i)}><Trash2 size={15} /></Button> : null}
        </div>
      ))}
      <Sheet open={!!seen} onOpenChange={(o) => { if (!o) setSeen(null); }} title={seen?.what || 'What you sent'} width={620}>
        {seen?.file ? (
          <div className="flex flex-col gap-3 p-5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={seen.file} alt={seen.what || 'What you sent'} className="max-h-[78dvh] w-full rounded-md border border-line object-contain" />
            <a href={seen.file} target="_blank" rel="noreferrer" className="self-start text-[13px] underline">Open in a new tab</a>
          </div>
        ) : null}
      </Sheet>
      <ConfirmDelete
        target={gone ? { url: `/api/my/sends/${gone.id}`, title: 'Delete this?', what: gone.what || 'What you sent', note: gone.status === 'Bank statement' ? 'The statement is deleted for good with everything that came from it: its bank lines and questions, the vouchers made only from it, and the opening balance it gave. Your photos and bills stay.' : 'It is deleted for good, with the voucher made from it. If the money is on your bank statement, that line will be asked again in Questions.' } : null}
        onClose={() => setGone(null)} onDeleted={() => setAgain((n) => n + 1)} />
    </Card>
  );
}
