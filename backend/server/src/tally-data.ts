/**
 * Loads one client's tally (§7.2) from the database and builds the report with the pure `buildTallyReport`.
 * The same payload feeds the Tally screen, the client share page (/c/[token]), snapshots and the PDF.
 */
import { buildTallyReport, rangeInstants, rangeLabel, type TallyEntry, type TallyReport } from '@ledgerlens/core';
import { and, asc, bankAccounts, bankLines, clients, entryProofs, eq, firms, gte, inArray, isNotNull, isNull, lt, notInArray, or, sql, transactions, type Tx } from '@ledgerlens/db';

export interface ClientReportPayload {
  version: 1;
  firm: { name: string };
  client: { id: string; name: string };
  period: { from: string; to: string; label: string };
  banks: { id: string; label: string }[];
  report: TallyReport;
  /** Cash in hand for the period (same rules as Bookkeeping → Cash Book). Absent in reports frozen before it existed. */
  cash?: CashSection | null;
}

export interface CashEntryRow {
  id: string;
  shortId: string;
  txnAt: string;
  partyName: string | null;
  narration: string | null;
  direction: 'in' | 'out';
  amountPaise: number;
  balancePaise: number;
  /** Cash withdrawn from / deposited in the client's own bank (not money received or spent). */
  transfer?: boolean;
  proofs: { kind: 'screenshot' | 'bill' | 'text'; captureId: string }[];
}

export interface CashSection {
  openingPaise: number;
  /** The day (YYYY-MM-DD) the opening cash is for, when it is inside the period. */
  openingOn?: string | null;
  inPaise: number;
  outPaise: number;
  closingPaise: number;
  inCount: number;
  outCount: number;
  /** First day (YYYY-MM-DD, IST) the running cash balance went below zero — some cash received may not be recorded. */
  negativeOn: string | null;
  lowestPaise: number;
  entries: CashEntryRow[];
}

const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * The client's Cash Book for a period: an entry is cash when its Paid via is the Cash account, or it is marked cash
 * with no account. Opening = the cash account's opening amount + every cash entry from its opening date to the period
 * start. Rejected / duplicate entries are left out; "direction unknown" counts as money out (as in the Cash Book).
 */
export async function loadCashSection(tx: Tx, firmId: string, p: { clientId: string; from: string; to: string }): Promise<CashSection | null> {
  const { start, end } = rangeInstants(p.from, p.to);
  const [acct] = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, p.clientId), eq(bankAccounts.kind, 'cash'))).limit(1);
  const isCash = acct
    ? or(eq(transactions.accountId, acct.id), and(isNull(transactions.accountId), eq(transactions.payMode, 'cash')))
    : and(isNull(transactions.accountId), eq(transactions.payMode, 'cash'));
  const live = and(eq(transactions.firmId, firmId), eq(transactions.clientId, p.clientId), isNotNull(transactions.amountPaise), notInArray(transactions.reviewState, ['rejected', 'duplicate']), isCash);
  const since = acct?.openingDate ? new Date(`${acct.openingDate}T00:00:00+05:30`) : null;
  // Entries before the opening date are already inside the opening cash.
  const from = since && since > start ? since : start;
  const rows = await tx.select().from(transactions).where(and(live, gte(transactions.txnAt, from), lt(transactions.txnAt, end))).orderBy(asc(transactions.txnAt), asc(transactions.createdAt));
  const [bf] = await tx
    .select({ net: sql<string>`coalesce(sum(case when ${transactions.direction} = 'inflow' then ${transactions.amountPaise} else -${transactions.amountPaise} end), 0)::bigint` })
    .from(transactions)
    .where(and(live, lt(transactions.txnAt, start), since ? gte(transactions.txnAt, since) : undefined));
  const openingPaise = (acct?.openingBalancePaise ?? 0) + Number(bf?.net ?? 0);
  // No cash at all for this client: the report leaves the Cash section out.
  if (!rows.length && openingPaise === 0) return null;
  const proofs = rows.length
    ? await tx.select({ txnId: entryProofs.transactionId, kind: entryProofs.kind, captureId: entryProofs.captureId, isPrimary: entryProofs.isPrimary }).from(entryProofs).where(inArray(entryProofs.transactionId, rows.map((r) => r.id)))
    : [];
  let bal = openingPaise;
  let lowest = openingPaise;
  // Already below zero at the start: it went negative on (or before) the first day shown.
  let negativeOn: string | null = openingPaise < 0 ? istDay(from) : null;
  let inPaise = 0, outPaise = 0, inCount = 0, outCount = 0;
  const entries: CashEntryRow[] = rows.map((t) => {
    const dir = t.direction === 'inflow' ? 'in' : 'out';
    const amt = t.amountPaise!;
    if (dir === 'in') { inPaise += amt; inCount++; } else { outPaise += amt; outCount++; }
    bal += dir === 'in' ? amt : -amt;
    if (bal < lowest) lowest = bal;
    if (bal < 0 && !negativeOn && t.txnAt) negativeOn = istDay(t.txnAt);
    return {
      id: t.id,
      shortId: t.shortId,
      txnAt: (t.txnAt ?? t.createdAt).toISOString(),
      partyName: t.partyName ?? (t.direction === 'inflow' ? t.payerName : t.payeeName),
      narration: t.narration ?? t.remarks,
      direction: dir,
      amountPaise: amt,
      balancePaise: bal,
      transfer: !!t.transferId,
      proofs: proofs.filter((x) => x.txnId === t.id).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)).map((x) => ({ kind: x.kind, captureId: x.captureId })),
    };
  });
  return { openingPaise, openingOn: since && since > start ? istDay(since) : null, inPaise, outPaise, closingPaise: bal, inCount, outCount, negativeOn, lowestPaise: lowest, entries };
}

export const accountLabel = (a: { bankName: string; accountMasked: string | null; nickname?: string | null; kind?: string }) =>
  a.kind === 'cash' ? 'Cash' : a.nickname || `${a.bankName}${a.accountMasked ? ` ${a.accountMasked.replace(/^X+/i, 'XX')}` : ''}`;

export async function loadTallyReport(tx: Tx, firmId: string, p: { clientId: string; from: string; to: string; accountIds?: string[] }): Promise<{ report: TallyReport; accounts: (typeof bankAccounts.$inferSelect)[] }> {
  const { start, end } = rangeInstants(p.from, p.to);
  const accounts = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, p.clientId))).orderBy(asc(bankAccounts.kind), asc(bankAccounts.bankName));
  const bankIds = accounts.filter((a) => a.kind === 'bank').map((a) => a.id);
  const chosen = p.accountIds?.length ? p.accountIds.filter((id) => bankIds.includes(id)) : bankIds;
  const cashIds = new Set(accounts.filter((a) => a.kind === 'cash').map((a) => a.id));

  const lines = chosen.length
    ? await tx
        .select()
        .from(bankLines)
        .where(and(eq(bankLines.firmId, firmId), inArray(bankLines.bankAccountId, chosen), gte(bankLines.postedAt, start), lt(bankLines.postedAt, end)))
        .orderBy(asc(bankLines.postedAt))
    : [];
  const txns = await tx
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.firmId, firmId), eq(transactions.clientId, p.clientId), gte(transactions.txnAt, start), lt(transactions.txnAt, end), notInArray(transactions.reviewState, ['rejected', 'duplicate']),
        // Proofs only: an entry made from a bank line is not a proof of it.
        sql`${transactions.source}::text <> 'statement'`,
        sql`coalesce(${transactions.billKind}, '') <> 'journal'`,
      ),
    )
    .orderBy(asc(transactions.txnAt));
  // Entries matched to a line of this period but dated just outside it still count as that line's proof.
  const lineTxnIds = lines.map((l) => l.transactionId).filter((x): x is string => !!x && !txns.some((t) => t.id === x));
  const extra = lineTxnIds.length ? await tx.select().from(transactions).where(and(eq(transactions.firmId, firmId), inArray(transactions.id, lineTxnIds))) : [];
  const all = [...txns, ...extra];
  const proofs = all.length
    ? await tx
        .select({ txnId: entryProofs.transactionId, kind: entryProofs.kind, captureId: entryProofs.captureId, isPrimary: entryProofs.isPrimary })
        .from(entryProofs)
        .where(inArray(entryProofs.transactionId, all.map((t) => t.id)))
    : [];
  const byTxn = new Map<string, typeof proofs>();
  for (const pr of proofs) byTxn.set(pr.txnId, [...(byTxn.get(pr.txnId) ?? []), pr]);

  const entries: TallyEntry[] = all
    .filter((t) => t.amountPaise != null)
    .map((t) => ({
      id: t.id,
      shortId: t.shortId,
      txnAt: t.txnAt,
      amountPaise: t.amountPaise!,
      direction: t.direction,
      partyName: t.partyName ?? (t.direction === 'inflow' ? t.payerName : t.payeeName),
      narration: t.narration ?? t.remarks,
      utr: t.utr,
      accountId: t.accountId,
      isCash: t.payMode === 'cash' || (!!t.accountId && cashIds.has(t.accountId)),
      reviewState: t.reviewState,
      reconState: t.reconState,
      bankLineId: t.bankLineId,
      payMode: t.payMode,
      proofs: (byTxn.get(t.id) ?? []).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)).map((x) => ({ kind: x.kind, shortId: t.shortId, captureId: x.captureId })),
    }));

  const report = buildTallyReport({
    period: { from: p.from, to: p.to },
    accountIds: chosen,
    accounts: accounts.map((a) => ({ id: a.id, kind: a.kind, bankName: a.bankName, accountMasked: a.accountMasked, nickname: a.nickname })),
    lines: lines.map((l) => ({ id: l.id, accountId: l.bankAccountId!, postedAt: l.postedAt, narration: l.narration, refNo: l.refNo, debitPaise: l.debitPaise, creditPaise: l.creditPaise, matchState: l.matchState, transactionId: l.transactionId, ignoreReason: l.ignoreReason })),
    entries,
  });
  return { report, accounts };
}

/** The full client-facing payload (firm + client + period + banks + report). JSON-safe (dates as ISO strings). */
export async function buildClientReport(tx: Tx, firmId: string, p: { clientId: string; from: string; to: string; accountIds?: string[] }): Promise<ClientReportPayload> {
  const [f] = await tx.select({ name: firms.name }).from(firms).where(eq(firms.id, firmId));
  const [c] = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.id, p.clientId)));
  if (!c) throw new Error('client not found');
  const { report, accounts } = await loadTallyReport(tx, firmId, p);
  const cash = await loadCashSection(tx, firmId, p);
  const chosen = new Set(report.accounts.map((a) => a.id));
  return JSON.parse(
    JSON.stringify({
      version: 1,
      firm: { name: f?.name ?? '' },
      client: c,
      period: { from: p.from, to: p.to, label: rangeLabel(p.from, p.to) },
      banks: accounts.filter((a) => chosen.has(a.id)).map((a) => ({ id: a.id, label: accountLabel(a) })),
      report,
      cash,
    }),
  ) as ClientReportPayload;
}

/** Proof captures that belong to a report (used to authorise /c/[token]/p/[id]). */
export function reportCaptureIds(r: ClientReportPayload): Set<string> {
  const ids = new Set<string>();
  for (const m of r.report.buckets.matched) for (const p of m.entry.proofs) ids.add(p.captureId);
  for (const e of r.report.buckets.proofNotInBank) for (const p of e.proofs) ids.add(p.captureId);
  for (const e of r.report.buckets.cashEntries) for (const p of e.proofs) ids.add(p.captureId);
  for (const e of r.cash?.entries ?? []) for (const p of e.proofs) ids.add(p.captureId);
  return ids;
}


