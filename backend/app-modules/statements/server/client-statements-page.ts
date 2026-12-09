import 'server-only';
import { and, asc, inArray, bankAccounts, bankLines, bankStatements, clients, desc, eq, gt, gte, ilike, isNull, lt, ne, notInArray, or, sql, transactions, type SQL } from '@ledgerlens/db';
import { parseInrToPaise } from '@ledgerlens/core/money';
import { orderByRunningBalance } from '@ledgerlens/core/statement-balance';
import { fyStartYear, istToday, rangeInstants } from '@ledgerlens/core/periods';
import { accountCells, accountCoverage, combineCoverage } from '@ledgerlens/core/statement-coverage';
import { accountLabel } from '@ledgerlens/server';
import type { FirmContext } from '../../shared/server/context';
import { resolveRangeParams } from '../../shared/server/period';
import { loadUncheckedProofs } from '../../review/server/unchecked-proofs';

const LINE_LIMIT = 20_000;

export type StatementsSP = { from?: string; to?: string; period?: string; preset?: string; account?: string; state?: string; q?: string; side?: string };

/** One client's statements by bank for the chosen period: accounts + coverage, files, bank lines (filtered), totals, proofs not in bank. Null when the client is not in this firm. */
export async function loadClientStatements(c: FirmContext, clientId: string, sp: StatementsSP) {
  const range = resolveRangeParams({ ...sp, preset: sp.preset ?? 'this_fy' });
  const { start, end } = rangeInstants(range.from, range.to);
  const fy = fyStartYear(istToday());
  const fyStart = new Date(`${fy}-04-01T00:00:00+05:30`);

  const d = await c.db(async (tx) => {
    const [cl] = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, c.firmId), eq(clients.id, clientId)));
    if (!cl) return null;
    const accts = await tx
      .select()
      .from(bankAccounts)
      .where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.clientId, clientId), eq(bankAccounts.kind, 'bank')))
      .orderBy(asc(bankAccounts.bankName), asc(bankAccounts.createdAt));
    const stmts = await tx.select().from(bankStatements).where(and(eq(bankStatements.firmId, c.firmId), eq(bankStatements.clientId, clientId))).orderBy(desc(bankStatements.createdAt)).limit(500);

    const account = sp.account && accts.some((a) => a.id === sp.account) ? sp.account : null;
    const conds: (SQL | undefined)[] = [
      eq(bankLines.firmId, c.firmId),
      eq(bankStatements.clientId, clientId),
      gte(bankLines.postedAt, start),
      lt(bankLines.postedAt, end),
      account ? eq(bankLines.bankAccountId, account) : undefined,
      // The "Unmatched proof" view lists proofs, not bank lines.
      sp.state === 'unmatched' ? sql`false` : sp.state === 'matched' ? eq(bankLines.matchState, 'matched') : sp.state === 'missing' ? eq(bankLines.matchState, 'unmatched') : sp.state === 'ignored' ? eq(bankLines.matchState, 'ignored') : undefined,
      sp.side === 'in' ? gt(bankLines.creditPaise, 0) : sp.side === 'out' ? gt(bankLines.debitPaise, 0) : undefined,
    ];
    const q = sp.q?.trim().slice(0, 100);
    if (q) {
      const amount = /^[₹\s\d,.]+$/.test(q) ? parseInrToPaise(q.replace(/[₹\s]/g, '')) : null;
      conds.push(or(ilike(bankLines.narration, `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`), ilike(bankLines.refNo, `%${q}%`), amount ? or(eq(bankLines.debitPaise, amount), eq(bankLines.creditPaise, amount)) : undefined));
    }
    const lines = await tx
      .select({
        id: bankLines.id,
        postedAt: bankLines.postedAt,
        narration: bankLines.narration,
        refNo: bankLines.refNo,
        debitPaise: bankLines.debitPaise,
        creditPaise: bankLines.creditPaise,
        balancePaise: bankLines.balancePaise,
        matchState: bankLines.matchState,
        ignoreReason: bankLines.ignoreReason,
        transactionId: bankLines.transactionId,
        bankAccountId: bankLines.bankAccountId,
      })
      .from(bankLines)
      .innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
      .where(and(...conds))
      .orderBy(desc(bankLines.postedAt), desc(bankLines.createdAt))
      .limit(LINE_LIMIT + 1);
    const [totals] = await tx
      .select({
        inP: sql<string>`coalesce(sum(${bankLines.creditPaise}), 0)`,
        outP: sql<string>`coalesce(sum(${bankLines.debitPaise}), 0)`,
        missing: sql<number>`count(*) filter (where ${bankLines.matchState} = 'unmatched')::int`,
        n: sql<number>`count(*)::int`,
      })
      .from(bankLines)
      .innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
      .where(and(...conds));
    // Proofs (screenshot / bill / message) that the tally could not find in the bank statements of this period.
    const cashIds = (await tx.select({ id: bankAccounts.id }).from(bankAccounts).where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.clientId, clientId), eq(bankAccounts.kind, 'cash')))).map((a) => a.id);
    const notInBank = await tx
      .select({
        id: transactions.id,
        txnAt: transactions.txnAt,
        party: transactions.partyName,
        amountPaise: transactions.amountPaise,
        direction: transactions.direction,
        accountId: transactions.accountId,
        reconState: transactions.reconState,
        kinds: sql<string[]>`coalesce((select array_agg(distinct p.kind::text) from entry_proofs p where p.transaction_id = "transactions"."id"), '{}')`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.firmId, c.firmId),
          eq(transactions.clientId, clientId),
          inArray(transactions.reconState, ['unmatched', 'unreconciled']),
          notInArray(transactions.reviewState, ['rejected', 'duplicate']),
          ne(transactions.payMode, 'cash'),
          gte(transactions.txnAt, start),
          lt(transactions.txnAt, end),
          cashIds.length ? or(isNull(transactions.accountId), notInArray(transactions.accountId, cashIds)) : undefined,
          account ? or(isNull(transactions.accountId), eq(transactions.accountId, account)) : undefined,
        ),
      )
      .orderBy(desc(transactions.txnAt))
      .limit(500);
    const unchecked = await loadUncheckedProofs(tx, c.firmId, clientId, start, end);
    return { cl, accts, stmts, lines, totals: totals!, account, notInBank, unchecked };
  });
  if (!d) return null;

  const visible = d.accts.filter((a) => !a.archivedAt || d.stmts.some((s) => s.bankAccountId === a.id));
  const label = new Map(d.accts.map((a) => [a.id, accountLabel(a)]));
  const coverage = new Map(
    visible.map((a) => [
      a.id,
      accountCoverage(
        d.stmts.filter((s) => s.bankAccountId === a.id && s.parseStatus === 'parsed' && s.periodStart && s.periodEnd && s.periodEnd >= fyStart).map((s) => ({ start: s.periodStart!, end: s.periodEnd! })),
        fy,
      ),
    ]),
  );

  const files = d.stmts.map((s) => ({
    id: s.id,
    fileName: s.fileName ?? s.fileKey.split('/').pop() ?? 'statement',
    source: s.source,
    parseStatus: s.parseStatus,
    parseError: s.parseError,
    bankAccountId: s.bankAccountId,
    accountLabel: s.bankAccountId ? (label.get(s.bankAccountId) ?? null) : null,
    detectedBank: s.bankName && s.bankName !== 'Unknown bank' ? s.bankName : null,
    detectedMasked: s.accountMasked,
    from: s.periodStart?.toISOString() ?? null,
    to: s.periodEnd?.toISOString() ?? null,
    rows: s.rowCount,
    fileKind: s.fileKind,
    createdAt: s.createdAt.toISOString(),
  }));
  // Same-day lines in bank order (the statement has no times), then newest first for the list.
  const inBankOrder = orderByRunningBalance(d.lines.slice(0, LINE_LIMIT).map((l) => ({ ...l, accountId: l.bankAccountId }))).reverse();
  const lines = inBankOrder.map((l) => ({
    id: l.id,
    postedAt: l.postedAt.toISOString(),
    narration: l.narration,
    refNo: l.refNo,
    debitPaise: l.debitPaise,
    creditPaise: l.creditPaise,
    balancePaise: l.balancePaise,
    matchState: l.matchState,
    ignoreReason: l.ignoreReason,
    transactionId: l.transactionId,
    account: l.bankAccountId ? (label.get(l.bankAccountId) ?? '') : '',
  }));

  return {
    client: { id: d.cl.id, name: d.cl.name },
    accounts: visible.map((a) => ({ id: a.id, label: accountLabel(a), bankName: a.bankName, last4: a.last4, archived: !!a.archivedAt, hasPassword: !!a.pdfPasswordEnc, cells: accountCells(coverage.get(a.id)!, fy) })),
    allCells: combineCoverage(visible.filter((a) => !a.archivedAt).map((a) => coverage.get(a.id)!), fy),
    fy,
    account: d.account,
    range,
    filters: { state: sp.state ?? '', q: sp.q ?? '', side: sp.side ?? '' },
    files,
    lines,
    truncated: d.lines.length > LINE_LIMIT,
    totals: { inPaise: Number(d.totals.inP), outPaise: Number(d.totals.outP), missing: d.totals.missing, count: d.totals.n },
    notInBank: d.notInBank.map((e) => ({ id: e.id, at: e.txnAt?.toISOString() ?? null, party: e.party, amountPaise: e.amountPaise ?? 0, direction: e.direction, paidVia: e.accountId ? (label.get(e.accountId) ?? null) : null, proofs: (e.kinds ?? []) as ('screenshot' | 'bill' | 'text')[], checked: e.reconState === 'unmatched' })),
    unchecked: d.unchecked,
  };
}
