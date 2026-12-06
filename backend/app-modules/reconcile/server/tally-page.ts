import 'server-only';
import { and, asc, bankLines, bankStatements, clients, count, eq, inArray, isNull, max, sql, type Tx } from '@ledgerlens/db';
import { accountLabel, loadTallyReport } from '@ledgerlens/server';
import { rangeInstants, rangeLabel } from '@ledgerlens/core/periods';
import type { FirmContext } from '../../shared/server/context';
import { loadUncheckedProofs, type UncheckedProof } from '../../review/server/unchecked-proofs';

/** Shapes the Tally screen (frontend recon/tally-view) renders. */
export type TallyLine = { id: string; accountId: string; postedAt: string; narration: string; refNo: string | null; debitPaise: number; creditPaise: number; matchState: string; transactionId: string | null; ignoreReason: string | null };
export type TallyEntryRow = { id: string; shortId: string; txnAt: string | null; amountPaise: number; direction: string; partyName: string | null; narration: string | null; utr: string | null; accountId: string | null; reconState: string; proofs: { kind: 'screenshot' | 'bill' | 'text'; captureId: string }[] };
export type TallyReportView = {
  totals: { bankDebits: number; bankCredits: number; bookOut: number; bookIn: number };
  buckets: { matched: { line: TallyLine; entry: TallyEntryRow }[]; missingProof: TallyLine[]; proofNotInBank: TallyEntryRow[]; ignored: TallyLine[]; cashEntries: TallyEntryRow[] };
  coverage: { byCount: number; byValue: number; lines?: number; perAccount: { accountId: string; byCount: number; missingCount: number; missingValue: number; lineCount: number; matchedCount: number }[]; perWeek: { weekStart: string; byCount: number }[] };
};
export interface TallyViewData { clientId: string; banks: { id: string; label: string }[]; selected: string[]; statements: number; report: TallyReportView; unchecked: UncheckedProof[]; hint: { from: string; to: string; label: string } | null }

/** Data for the Tally screen and for Bookkeeping → "Compare with bank" (same engine, same numbers). */
export async function loadTallyPage(c: FirmContext, p: { clientId?: string; from: string; to: string; banks?: string }) {
  return c.db(async (tx) => {
    const cl = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, c.firmId), isNull(clients.archivedAt))).orderBy(asc(clients.name));
    const clientId = p.clientId && cl.some((x) => x.id === p.clientId) ? p.clientId : cl[0]?.id;
    if (!clientId) return { clients: cl, data: null as TallyViewData | null };
    const wanted = (p.banks ?? '').split(',').filter((x) => /^[0-9a-f-]{36}$/.test(x));
    const { report, accounts } = await loadTallyReport(tx, c.firmId, { clientId, from: p.from, to: p.to, accountIds: wanted });
    const [st] = await tx.select({ n: count(), last: max(bankStatements.updatedAt) }).from(bankStatements).where(and(eq(bankStatements.firmId, c.firmId), eq(bankStatements.clientId, clientId), eq(bankStatements.parseStatus, 'parsed')));
    const data: TallyViewData = {
      clientId,
      banks: accounts.filter((a) => a.kind === 'bank' && !a.archivedAt).map((a) => ({ id: a.id, label: accountLabel(a) })),
      selected: wanted,
      statements: st?.n ?? 0,
      report: JSON.parse(JSON.stringify(report)),
      hint: report.coverage.lines === 0 && report.buckets.ignored.length === 0 ? await latestLinesMonth(tx, c.firmId, clientId, wanted) : null,
      unchecked: await loadUncheckedProofs(tx, c.firmId, clientId, rangeInstants(p.from, p.to).start, rangeInstants(p.from, p.to).end),
    };
    return { clients: cl, data };
  });
}

/**
 * When the chosen period has no bank lines, the month of the newest bank line for these banks (IST), so the
 * screen can offer "show Nov 2026" instead of a misleading empty tally.
 */
async function latestLinesMonth(tx: Tx, firmId: string, clientId: string, accountIds: string[]) {
  const [row] = await tx
    .select({ m: sql<string | null>`to_char(max(${bankLines.postedAt}) at time zone 'Asia/Kolkata', 'YYYY-MM')` })
    .from(bankLines)
    .innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
    .where(and(eq(bankLines.firmId, firmId), eq(bankStatements.clientId, clientId), accountIds.length ? inArray(bankLines.bankAccountId, accountIds) : undefined));
  if (!row?.m) return null;
  const [y, mo] = row.m.split('-').map(Number) as [number, number];
  const from = `${row.m}-01`;
  const to = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  return { from, to, label: rangeLabel(from, to) };
}
