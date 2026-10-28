import { notFound } from 'next/navigation';
import { and, bankStatements, clientGroups, clients, desc, eq, exports, sql } from '@ledgerlens/db';
import { requireFirm } from '@/lib/context';
import { resolvePeriod } from '@/lib/period';
import { ClientDetail } from './client-detail';

export const metadata = { title: 'Client' };
export const dynamic = 'force-dynamic';

export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const c = await requireFirm('read', `/clients/${id}`);
  const { period, start, end } = resolvePeriod();
  const d = await c.db(async (tx) => {
    const [cl] = await tx.select().from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, id)));
    if (!cl) return null;
    const groups = await tx.select().from(clientGroups).where(and(eq(clientGroups.firmId, c.firmId), eq(clientGroups.clientId, id)));
    const [stats] = (await tx.execute(sql`
      select count(*)::int as total,
        count(*) filter (where review_state = 'needs_review')::int as review,
        coalesce(sum(amount_paise) filter (where direction = 'inflow' and review_state in ('auto_approved','approved')), 0)::bigint as "in",
        coalesce(sum(amount_paise) filter (where direction <> 'inflow' and review_state in ('auto_approved','approved')), 0)::bigint as "out",
        count(*) filter (where recon_state = 'unmatched')::int as unmatched
      from transactions where firm_id = ${c.firmId} and client_id = ${id} and txn_at >= ${start.toISOString()}::timestamptz and txn_at < ${end.toISOString()}::timestamptz`)) as unknown as { total: number; review: number; in: string; out: string; unmatched: number }[];
    const stmts = await tx.select().from(bankStatements).where(and(eq(bankStatements.firmId, c.firmId), eq(bankStatements.clientId, id))).orderBy(desc(bankStatements.createdAt));
    const exps = await tx.select().from(exports).where(and(eq(exports.firmId, c.firmId), eq(exports.clientId, id))).orderBy(desc(exports.createdAt)).limit(20);
    return { cl, groups, stats: stats!, stmts, exps };
  });
  if (!d) notFound();
  return (
    <ClientDetail
      period={period}
      client={{ id: d.cl.id, name: d.cl.name, code: d.cl.code, gstin: d.cl.gstin, notes: d.cl.notes }}
      groups={d.groups.map((g) => ({ id: g.id, name: g.groupName, captureEnabled: g.captureEnabled, botIsAdmin: g.botIsAdmin }))}
      stats={{ total: d.stats.total, review: d.stats.review, inPaise: Number(d.stats.in), outPaise: Number(d.stats.out), unmatched: d.stats.unmatched }}
      statements={d.stmts.map((s) => ({ id: s.id, bank: s.bankName, rows: s.rowCount, from: s.periodStart?.toISOString() ?? null, to: s.periodEnd?.toISOString() ?? null, status: s.status }))}
      exports={d.exps.map((e) => ({ id: e.id, status: e.status, fileName: e.fileName, createdAt: e.createdAt.toISOString() }))}
      canManage={c.can('manage_clients')}
      canExport={c.can('export')}
    />
  );
}
