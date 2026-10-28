import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { eq, transactions } from '@ledgerlens/db';
import { requireFirm } from '@/lib/context';
import { loadBankMatch, loadHistory, loadTxn } from '@/lib/data/transactions';
import { findTxnFirm } from '@/lib/links';
import { TxnDetailClient } from './detail-client';

export const metadata = { title: 'Transaction' };
export const dynamic = 'force-dynamic';

/** Permanent record link (§11.3). If the record belongs to another of the user's firms, switch to it. */
export default async function TxnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const c = await requireFirm('read', `/t/${id}`);
  const data = await c.db(async (tx) => {
    const t = await loadTxn(tx, c.firmId, id);
    if (!t) return null;
    const [row] = await tx.select({ lineId: transactions.bankLineId }).from(transactions).where(eq(transactions.id, id));
    return { txn: t, history: await loadHistory(tx, c.firmId, id), bank: await loadBankMatch(tx, row?.lineId ?? null) };
  });
  if (!data) {
    const other = c.impersonating ? null : await findTxnFirm(c.user.id, { id });
    if (other) redirect(`/api/me/firm?firmId=${other.firmId}&next=${encodeURIComponent(`/t/${id}`)}`);
    notFound();
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 pb-5">
        <Link href="/ledger" className="text-[13px] text-text-3 underline underline-offset-2">Ledger</Link>
        <span className="text-text-3">/</span>
        <h1 className="text-2xl font-semibold">{data.txn.groupName ?? 'Transaction'} <span className="num text-text-3">#{data.txn.shortId}</span></h1>
      </div>
      <TxnDetailClient data={data} canEdit={c.can('review')} presets={c.firm.settings.ask_presets} />
    </>
  );
}
