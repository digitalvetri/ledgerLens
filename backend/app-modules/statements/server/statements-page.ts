import 'server-only';
import { and, asc, bankAccounts, bankStatements, clients, eq, inArray, isNotNull, isNull, sql } from '@ledgerlens/db';
import { accountLabel } from '@ledgerlens/server';
import { ACTION_STATUSES, accountCoverage, combineCoverage, type MonthCell } from '@ledgerlens/core/statement-coverage';
import type { FirmContext } from '../../shared/server/context';

export interface StatementsClientRow {
  id: string;
  name: string;
  banks: { id: string; label: string; latest: string | null }[];
  coverage: MonthCell[];
  actions: Record<string, number>;
  reading: number;
}

/** Statements home for financial year `fy` (Apr–Mar): per client its banks, month coverage, statements needing action and being read. */
export async function loadStatementsHome(c: FirmContext, fy: number): Promise<StatementsClientRow[]> {
  const fyStart = new Date(`${fy}-04-01T00:00:00+05:30`);
  const fyEnd = new Date(`${fy + 1}-04-01T00:00:00+05:30`);
  const d = await c.db(async (tx) => {
    const cls = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, c.firmId), isNull(clients.archivedAt))).orderBy(asc(clients.name));
    const accts = await tx
      .select()
      .from(bankAccounts)
      .where(and(eq(bankAccounts.firmId, c.firmId), eq(bankAccounts.kind, 'bank'), isNull(bankAccounts.archivedAt)))
      .orderBy(asc(bankAccounts.bankName));
    // parsed statement periods overlapping the FY (coverage)
    const periods = await tx
      .select({ accountId: bankStatements.bankAccountId, start: bankStatements.periodStart, end: bankStatements.periodEnd })
      .from(bankStatements)
      .where(
        and(
          eq(bankStatements.firmId, c.firmId),
          eq(bankStatements.parseStatus, 'parsed'),
          isNotNull(bankStatements.bankAccountId),
          sql`${bankStatements.periodStart} < ${fyEnd.toISOString()}::timestamptz and ${bankStatements.periodEnd} >= ${fyStart.toISOString()}::timestamptz`,
        ),
      );
    // latest date covered per account (any year)
    const latest = await tx
      .select({ accountId: bankStatements.bankAccountId, last: sql<string>`max(${bankStatements.periodEnd})` })
      .from(bankStatements)
      .where(and(eq(bankStatements.firmId, c.firmId), eq(bankStatements.parseStatus, 'parsed'), isNotNull(bankStatements.bankAccountId)))
      .groupBy(bankStatements.bankAccountId);
    const actions = await tx
      .select({ clientId: bankStatements.clientId, status: bankStatements.parseStatus, n: sql<number>`count(*)::int` })
      .from(bankStatements)
      .where(and(eq(bankStatements.firmId, c.firmId), inArray(bankStatements.parseStatus, [...ACTION_STATUSES])))
      .groupBy(bankStatements.clientId, bankStatements.parseStatus);
    const reading = await tx
      .select({ clientId: bankStatements.clientId, n: sql<number>`count(*)::int` })
      .from(bankStatements)
      .where(and(eq(bankStatements.firmId, c.firmId), inArray(bankStatements.parseStatus, ['queued', 'extracting'])))
      .groupBy(bankStatements.clientId);
    return { cls, accts, periods, latest, actions, reading };
  });

  const latestBy = new Map(d.latest.map((l) => [l.accountId!, l.last ? new Date(l.last).toISOString() : null]));
  const periodsBy = new Map<string, { start: Date; end: Date }[]>();
  for (const p of d.periods) if (p.accountId && p.start && p.end) periodsBy.set(p.accountId, [...(periodsBy.get(p.accountId) ?? []), { start: p.start, end: p.end }]);

  const rows: StatementsClientRow[] = d.cls.map((cl) => {
    const accts = d.accts.filter((a) => a.clientId === cl.id);
    const actions: Record<string, number> = {};
    for (const a of d.actions) if (a.clientId === cl.id) actions[a.status] = a.n;
    return {
      id: cl.id,
      name: cl.name,
      banks: accts.map((a) => ({ id: a.id, label: accountLabel(a), latest: latestBy.get(a.id) ?? null })),
      coverage: combineCoverage(accts.map((a) => accountCoverage(periodsBy.get(a.id) ?? [], fy)), fy),
      actions,
      reading: d.reading.find((r) => r.clientId === cl.id)?.n ?? 0,
    };
  });
  // Clients that need action (or have statements being read) first, then clients with bank accounts, then those with none; A–Z within each.
  const rank = (r: StatementsClientRow) => (Object.values(r.actions).some((n) => n > 0) || r.reading ? 0 : r.banks.length ? 1 : 2);
  rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return rows;
}
