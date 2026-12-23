'use client';
import * as React from 'react';
import { Badge, Card } from '@ledgerlens/ui';
import { istDate, istTime } from '../../shared/ui/format';
import { api } from '../../shared/ui/fetch';

type Item = { id: string; at: string; what: string; status: string; failed: boolean; error: string | null };

const tone = (i: Item) => (i.failed ? 'bad' : i.status === 'Done' || i.status === 'Saved' || i.status === 'Bank statement' ? 'ok' : i.status === 'No money in it' ? 'neutral' : 'warn');

/** The latest things the user sent, with a plain status. Refreshes while anything is still being read. */
export function RecentSends({ refreshKey = 0 }: { refreshKey?: number }) {
  const [items, setItems] = React.useState<Item[] | null>(null);
  React.useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const r = await api<{ items: Item[] }>('/api/my/sends');
        if (stop) return;
        setItems(r.items);
        if (r.items.some((i) => i.status === 'Waiting' || i.status === 'Reading')) timer = setTimeout(load, 4000);
      } catch {
        if (!stop) setItems([]);
      }
    };
    void load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [refreshKey]);
  if (!items) return <Card className="p-4 text-sm text-text-3">Loading…</Card>;
  if (!items.length) return <Card className="p-4 text-sm text-text-3">Nothing sent yet.</Card>;
  return (
    <Card className="divide-y divide-line">
      {items.map((i) => (
        <div key={i.id} className="flex items-start gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">{i.what || '—'}</p>
            <p className="num text-[12px] text-text-3">{istDate(i.at)} · {istTime(i.at)}{i.failed && i.error ? ` · ${i.error}` : ''}</p>
          </div>
          <Badge tone={tone(i)}>{i.status}</Badge>
        </div>
      ))}
    </Card>
  );
}
