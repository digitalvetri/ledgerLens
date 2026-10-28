import { Suspense } from 'react';
import { and, asc, bankLines, bankStatements, clients, eq, gte, inArray, isNull, lt, ne, notInArray, transactions } from '@ledgerlens/db';
import { requireFirm } from '@/lib/context';
import { resolvePeriod } from '@/lib/period';
import { ReconView } from './recon-view';

export const metadata = { title: 'Reconciliation' };
export const dynamic = 'force-dynamic';

export default async function ReconPage({ searchParams }: { searchParams: Promise<{ client?: string; period?: string; upload?: string }> }) {
  const sp = await searchParams;
  const c = await requireFirm('read', '/recon');
  const { period, current, start, end } = resolvePeriod(sp.period);
  const data = await c.db(async (tx) => {
    const cl = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, c.firmId), isNull(clients.archivedAt))).orderBy(asc(clients.name));
    const clientId = sp.client && cl.some((x) => x.id === sp.client) ? sp.client : cl[0]?.id;
    if (!clientId) return { cl, clientId: null, txns: [], lines: [], statements: 0 };
    const txns = await tx
      .select({ id: transactions.id, amountPaise: transactions.amountPaise, utr: transactions.utr, txnAt: transactions.txnAt, direction: transactions.direction, payee: transactions.payeeName, payer: transactions.payerName, reconState: transactions.reconState, reconConfidence: transactions.reconConfidence, bankLineId: transactions.bankLineId, reconNote: transactions.reconNote, shortId: transactions.shortId })
      .from(transactions)
      .where(and(eq(transactions.firmId, c.firmId), eq(transactions.clientId, clientId), gte(transactions.txnAt, start), lt(transactions.txnAt, end), notInArray(transactions.reviewState, ['rejected', 'duplicate'])))
      .orderBy(asc(transactions.txnAt));
    const stmts = await tx.select({ id: bankStatements.id }).from(bankStatements).where(and(eq(bankStatements.firmId, c.firmId), eq(bankStatements.clientId, clientId)));
    const lines = stmts.length
      ? await tx
          .select({ id: bankLines.id, postedAt: bankLines.postedAt, narration: bankLines.narration, debitPaise: bankLines.debitPaise, creditPaise: bankLines.creditPaise, utr: bankLines.extractedUtr, matchState: bankLines.matchState, transactionId: bankLines.transactionId })
          .from(bankLines)
          .where(and(inArray(bankLines.statementId, stmts.map((s) => s.id)), gte(bankLines.postedAt, new Date(start.getTime() - 86_400_000)), lt(bankLines.postedAt, new Date(end.getTime() + 86_400_000)), ne(bankLines.matchState, 'ignored')))
          .orderBy(asc(bankLines.postedAt))
      : [];
    return { cl, clientId, txns, lines, statements: stmts.length };
  });
  return (
    <Suspense>
      <ReconView
        clients={data.cl}
        clientId={data.clientId}
        period={period}
        current={current}
        statements={data.statements}
        openUpload={sp.upload === '1'}
        canReconcile={c.can('reconcile')}
        txns={data.txns.map((t) => ({ ...t, txnAt: t.txnAt?.toISOString() ?? null }))}
        lines={data.lines.map((l) => ({ ...l, postedAt: l.postedAt.toISOString() }))}
      />
    </Suspense>
  );
}
