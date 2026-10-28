import { Suspense } from 'react';
import { and, asc, clientGroups, desc, eq, gte, ilike, isNotNull, lt, or, sql, transactions, type SQL } from '@ledgerlens/db';
import { requireFirm } from '@/lib/context';
import { baseTxnQuery, toDTO } from '@/lib/data/transactions';
import { resolvePeriod } from '@/lib/period';
import { LedgerView } from './ledger-view';

export const metadata = { title: 'Ledger' };
export const dynamic = 'force-dynamic';

const STATES = ['auto_approved', 'approved', 'needs_review', 'rejected', 'duplicate'] as const;
const UUID = /^[0-9a-f-]{36}$/;

export default async function LedgerPage({ searchParams }: { searchParams: Promise<{ group?: string; period?: string; state?: string; q?: string; recon?: string; client?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/ledger');
  const { period, current, start, end } = resolvePeriod(sp.period);
  const started = performance.now();
  const data = await c.db(async (tx) => {
    const groups = await tx.select({ id: clientGroups.id, name: clientGroups.groupName }).from(clientGroups).where(and(eq(clientGroups.firmId, c.firmId), isNotNull(clientGroups.clientId))).orderBy(asc(clientGroups.groupName));
    const conds: (SQL | undefined)[] = [
      eq(transactions.firmId, c.firmId),
      gte(transactions.txnAt, start),
      lt(transactions.txnAt, end),
      sp.group && UUID.test(sp.group) ? eq(transactions.clientGroupId, sp.group) : undefined,
      sp.client && UUID.test(sp.client) ? eq(transactions.clientId, sp.client) : undefined,
      sp.state && (STATES as readonly string[]).includes(sp.state) ? eq(transactions.reviewState, sp.state as (typeof STATES)[number]) : undefined,
      sp.recon === 'unmatched' ? eq(transactions.reconState, 'unmatched') : undefined,
    ];
    const q = sp.q?.trim();
    if (q) {
      const digits = q.replace(/\s/g, '');
      conds.push(or(ilike(transactions.payeeName, `%${q}%`), ilike(transactions.payerName, `%${q}%`), ilike(transactions.remarks, `%${q}%`), /^\d{3,12}$/.test(digits) ? sql`${transactions.utr} like ${'%' + digits + '%'}` : undefined));
    }
    const rows = await baseTxnQuery(tx).where(and(...conds)).orderBy(desc(transactions.txnAt)).limit(25000);
    return { groups, rows: rows.map(toDTO) };
  });
  const queryMs = Math.round(performance.now() - started);
  return (
    <Suspense>
      <LedgerView
        rows={data.rows}
        groups={data.groups}
        period={period}
        current={current}
        group={sp.group ?? ''}
        state={sp.state ?? ''}
        q={sp.q ?? ''}
        queryMs={queryMs}
        canEdit={c.can('review')}
        canExport={c.can('export')}
        presets={c.firm.settings.ask_presets}
      />
    </Suspense>
  );
}
