'use client';
import Link from 'next/link';
import { MobileCardList } from '@ledgerlens/ui';

export function ClientsMobileList({ rows }: { rows: { id: string; name: string; captures: number; review: number }[] }) {
  return (
    <MobileCardList
      items={rows}
      keyOf={(r) => r.id}
      render={(r) => (
        <Link href={`/clients/${r.id}`} className="flex items-center justify-between">
          <span className="font-medium">{r.name}</span>
          <span className="num text-[13px] text-text-3">{r.captures} · {r.review ? `${r.review} review` : 'ok'}</span>
        </Link>
      )}
    />
  );
}
