import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { requireFirm } from '@ledgerlens/modules/shared/server/context';
import { resolveRangeParams } from '@ledgerlens/modules/shared/server/period';
import { clientOfGroup } from '@ledgerlens/modules/ledger/server/ledger-page';
import { loadCompanyList } from '@ledgerlens/modules/bookkeeping/server/company-list';
import { BooksHome } from '@ledgerlens/modules/bookkeeping/ui/books-home';

export const metadata = { title: 'Ledger' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/;
type SP = { group?: string; client?: string; period?: string; from?: string; to?: string; preset?: string };

/** Ledger: list of companies → /ledger/[clientId]. Old flat-ledger links (?client= / ?group=) redirect there. */
export default async function LedgerPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/ledger');
  const keep = new URLSearchParams(Object.entries({ period: sp.period, from: sp.from, to: sp.to, preset: sp.preset }).filter(([, v]) => v) as [string, string][]);
  if (sp.client && UUID.test(sp.client)) redirect(`/ledger/${sp.client}${keep.size ? `?${keep}` : ''}`);
  if (sp.group && UUID.test(sp.group)) {
    const clientId = await clientOfGroup(c, sp.group);
    if (clientId) redirect(`/ledger/${clientId}?${new URLSearchParams([...keep, ['group', sp.group]])}`);
  }
  const range = resolveRangeParams(sp);
  const { rows, hint } = await loadCompanyList(c, range, { ledger: true });
  return (
    <Suspense>
      <BooksHome rows={rows} period={range} base="/ledger" hint={hint} />
    </Suspense>
  );
}
