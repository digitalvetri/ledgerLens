/**
 * Export data loading (§11). Pure functions over a `Tx` — always call inside withFirm(firmId, …).
 *
 * Inclusion rules (also used by the web Exports page, so app numbers == file numbers):
 *  - A transaction belongs to period P when coalesce(txn_at, capture.message_ts) ∈ [start(P), end(P)) in IST.
 *  - **Ledger** rows = review_state ∈ {auto_approved, approved}. Totals (in/out) are computed from these only.
 *  - **Exceptions** = review_state ∈ {needs_review, rejected, duplicate}, plus ledger rows whose
 *    recon_state = 'unmatched' (screenshot with no bank line), plus unmatched bank lines of the
 *    group's client in the period (bank entry without screenshot).
 *  - A group "has activity" in P when it has ≥ 1 transaction of any review state in P.
 */
import { decryptSecret, periodRange } from '@ledgerlens/core';
import { explainedIn } from './bank-line-explained';
import {
  and,
  bankLines,
  bankStatements,
  captures,
  clientGroups,
  clients,
  eq,
  firms,
  gte,
  lt,
  sql,
  transactionEdits,
  transactions,
  user,
  type FirmSettings,
  type Tx,
  type SQL,
} from '@ledgerlens/db';

export const LEDGER_STATES = ['auto_approved', 'approved'] as const;
export const EXCEPTION_STATES = ['needs_review', 'rejected', 'duplicate'] as const;

export interface ExportRow {
  txnId: string;
  shortId: string;
  at: Date;
  amountPaise: number | null;
  direction: 'outflow' | 'inflow' | 'unknown';
  utr: string | null;
  upiTxnId: string | null;
  provider: string;
  txnStatus: string;
  payerName: string | null;
  payerVpa: string | null;
  payeeName: string | null;
  payeeVpa: string | null;
  remarks: string | null;
  reviewState: string;
  reconState: string;
  validationFlags: string[];
  senderName: string | null;
  senderPhone: string | null;
  messageTs: Date;
  caption: string | null;
  imageKey: string | null;
  groupId: string | null;
  groupName: string;
}

export interface ExportBankLine {
  id: string;
  postedAt: Date;
  narration: string;
  refNo: string | null;
  extractedUtr: string | null;
  debitPaise: number;
  creditPaise: number;
}

export interface ExportEdit {
  at: Date;
  txnShortId: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  userName: string | null;
}

export interface GroupExportData {
  firm: { id: string; name: string; slug: string; settings: FirmSettings };
  /** For a client-level workbook, `group` describes the client and `groupColumn` is true. */
  group: { id: string; name: string; shortId: string; botIsAdmin: boolean; inviteCode: string | null };
  clientId: string | null;
  clientName: string | null;
  period: string;
  groupColumn: boolean;
  rows: ExportRow[];
  bankUnmatched: ExportBankLine[];
  edits: ExportEdit[];
}

const atExpr = sql<Date>`coalesce(${transactions.txnAt}, ${captures.messageTs}, ${transactions.createdAt})`;
/**
 * The group an entry belongs to. An entry made from a file (a bill, statement or sheet sent on WhatsApp or uploaded)
 * carries the client but not the group: it goes to the client's first group, so every entry is exported exactly once.
 */
const groupOf = sql<string | null>`coalesce(${transactions.clientGroupId}, (select g.id from client_groups g where g.firm_id = ${transactions.firmId} and g.client_id = ${transactions.clientId} order by g.created_at, g.id limit 1))`;
const inGroup = (groupId: string) => sql`${groupOf} = ${groupId}::uuid`;
/** Period filter on the raw expression (drizzle does not map Date params for sql expressions). */
const atInPeriod = (start: Date, end: Date) =>
  sql`${atExpr} >= ${start.toISOString()}::timestamptz and ${atExpr} < ${end.toISOString()}::timestamptz`;

async function loadRows(tx: Tx, firmId: string, period: string, where: SQL | undefined): Promise<ExportRow[]> {
  const { start, end } = periodRange(period);
  const rows = await tx
    .select({
      txnId: transactions.id,
      shortId: transactions.shortId,
      at: atExpr,
      amountPaise: transactions.amountPaise,
      direction: transactions.direction,
      utr: transactions.utr,
      upiTxnId: transactions.upiTxnId,
      provider: transactions.provider,
      txnStatus: transactions.txnStatus,
      payerName: sql<string | null>`coalesce(${transactions.payerName}, case when ${transactions.direction} = 'inflow' then ${transactions.partyName} end)`,
      payerVpa: transactions.payerVpa,
      payeeName: sql<string | null>`coalesce(${transactions.payeeName}, case when ${transactions.direction} = 'outflow' then ${transactions.partyName} end)`,
      payeeVpa: transactions.payeeVpa,
      remarks: sql<string | null>`coalesce(${transactions.remarks}, ${transactions.narration})`,
      reviewState: transactions.reviewState,
      reconState: transactions.reconState,
      validationFlags: transactions.validationFlags,
      // From a file: who sent it is the file's kind (Bill, Statement, …); when it came is when the entry was made.
      senderName: sql<string | null>`coalesce(${captures.senderName}, case when ${transactions.captureId} is null then initcap(replace(${transactions.source}::text, '_', ' ')) end)`,
      senderPhone: captures.senderPhone,
      messageTs: sql<Date>`coalesce(${captures.messageTs}, ${transactions.createdAt})`,
      caption: captures.caption,
      imageKey: captures.imageKey,
      groupId: groupOf,
      groupName: clientGroups.groupName,
    })
    .from(transactions)
    .leftJoin(captures, eq(captures.id, transactions.captureId))
    .leftJoin(clientGroups, sql`${clientGroups.id} = ${groupOf}`)
    .where(and(eq(transactions.firmId, firmId), where, explainedIn('transactions'), atInPeriod(start, end)))
    .orderBy(atExpr, transactions.shortId);
  return rows.map((r) => ({ ...r, at: new Date(r.at), messageTs: new Date(r.messageTs), groupName: r.groupName ?? '' }));
}

async function loadBankUnmatched(tx: Tx, firmId: string, clientId: string | null, period: string): Promise<ExportBankLine[]> {
  if (!clientId) return [];
  const { start, end } = periodRange(period);
  return tx
    .select({
      id: bankLines.id,
      postedAt: bankLines.postedAt,
      narration: bankLines.narration,
      refNo: bankLines.refNo,
      extractedUtr: bankLines.extractedUtr,
      debitPaise: bankLines.debitPaise,
      creditPaise: bankLines.creditPaise,
    })
    .from(bankLines)
    .innerJoin(bankStatements, eq(bankStatements.id, bankLines.statementId))
    .where(
      and(
        eq(bankLines.firmId, firmId),
        eq(bankStatements.clientId, clientId),
        // every line that is no entry yet, also one a rule set aside (a bank charge, interest) that nobody confirmed
        sql`(${bankLines.matchState} = 'unmatched' or exists (select 1 from transactions t where t.bank_line_id = ${bankLines.id} and t.source = 'statement' and t.review_state not in ('rejected', 'duplicate') and not ${explainedIn('t')}))`,
        gte(bankLines.postedAt, start),
        lt(bankLines.postedAt, end),
      ),
    )
    .orderBy(bankLines.postedAt);
}

async function loadEdits(tx: Tx, firmId: string, period: string, where: SQL | undefined): Promise<ExportEdit[]> {
  const { start, end } = periodRange(period);
  return tx
    .select({
      at: transactionEdits.createdAt,
      txnShortId: transactions.shortId,
      field: transactionEdits.field,
      oldValue: transactionEdits.oldValue,
      newValue: transactionEdits.newValue,
      userName: user.name,
    })
    .from(transactionEdits)
    .innerJoin(transactions, eq(transactions.id, transactionEdits.transactionId))
    .leftJoin(user, eq(user.id, transactionEdits.userId))
    .where(and(eq(transactionEdits.firmId, firmId), where, gte(transactionEdits.createdAt, start), lt(transactionEdits.createdAt, end)))
    .orderBy(transactionEdits.createdAt);
}

async function loadFirm(tx: Tx, firmId: string) {
  const [f] = await tx.select({ id: firms.id, name: firms.name, slug: firms.slug, settings: firms.settings }).from(firms).where(eq(firms.id, firmId));
  if (!f) throw new Error('firm not found');
  return f;
}

function decryptInvite(enc: string | null): string | null {
  if (!enc || !process.env.ENCRYPTION_KEY) return null;
  try {
    return decryptSecret(enc, process.env.ENCRYPTION_KEY);
  } catch {
    return null;
  }
}

export async function loadGroupExportData(tx: Tx, p: { firmId: string; groupId: string; period: string }): Promise<GroupExportData> {
  const firm = await loadFirm(tx, p.firmId);
  const [g] = await tx
    .select({ group: clientGroups, clientName: clients.name })
    .from(clientGroups)
    .leftJoin(clients, eq(clients.id, clientGroups.clientId))
    .where(and(eq(clientGroups.firmId, p.firmId), eq(clientGroups.id, p.groupId)));
  if (!g) throw new Error('group not found');
  const byGroup = inGroup(p.groupId);
  return {
    firm,
    group: { id: g.group.id, name: g.group.groupName, shortId: g.group.shortId, botIsAdmin: g.group.botIsAdmin, inviteCode: decryptInvite(g.group.inviteCode) },
    clientId: g.group.clientId,
    clientName: g.clientName,
    period: p.period,
    groupColumn: false,
    rows: await loadRows(tx, p.firmId, p.period, byGroup),
    bankUnmatched: await loadBankUnmatched(tx, p.firmId, g.group.clientId, p.period),
    edits: await loadEdits(tx, p.firmId, p.period, byGroup),
  };
}

/** Client-level workbook (secondary option): all groups of one client with a Group column. */
export async function loadClientExportData(tx: Tx, p: { firmId: string; clientId: string; period: string }): Promise<GroupExportData> {
  const firm = await loadFirm(tx, p.firmId);
  const [c] = await tx.select().from(clients).where(and(eq(clients.firmId, p.firmId), eq(clients.id, p.clientId)));
  if (!c) throw new Error('client not found');
  const byClient = eq(transactions.clientId, p.clientId);
  return {
    firm,
    group: { id: c.id, name: c.name, shortId: c.id.slice(0, 4), botIsAdmin: false, inviteCode: null },
    clientId: c.id,
    clientName: c.name,
    period: p.period,
    groupColumn: true,
    rows: await loadRows(tx, p.firmId, p.period, byClient),
    bankUnmatched: await loadBankUnmatched(tx, p.firmId, c.id, p.period),
    edits: await loadEdits(tx, p.firmId, p.period, byClient),
  };
}

export interface GroupActivity {
  groupId: string;
  groupName: string;
  shortId: string;
  clientId: string | null;
  clientName: string | null;
  /** Ledger rows (auto_approved + approved). */
  rows: number;
  totalInPaise: number;
  totalOutPaise: number;
  needsReview: number;
  /** All transactions of any review state in the period. */
  activity: number;
}

/** Per-group counts for the period — every mapped group (with a client), including those with zero activity. */
export async function groupActivityCounts(tx: Tx, firmId: string, period: string): Promise<GroupActivity[]> {
  const { start, end } = periodRange(period);
  const ledger = sql`${transactions.reviewState} in ('auto_approved', 'approved')`;
  const stats = tx
    .select({
      groupId: sql<string | null>`${groupOf}`.as('group_id'),
      rows: sql<number>`count(*) filter (where ${ledger})`.as('rows'),
      tin: sql<number>`coalesce(sum(${transactions.amountPaise}) filter (where ${ledger} and ${transactions.direction} = 'inflow'), 0)`.as('tin'),
      tout: sql<number>`coalesce(sum(${transactions.amountPaise}) filter (where ${ledger} and ${transactions.direction} = 'outflow'), 0)`.as('tout'),
      review: sql<number>`count(*) filter (where ${transactions.reviewState} = 'needs_review')`.as('review'),
      activity: sql<number>`count(*)`.as('activity'),
    })
    .from(transactions)
    .leftJoin(captures, eq(captures.id, transactions.captureId))
    .where(and(eq(transactions.firmId, firmId), explainedIn('transactions'), atInPeriod(start, end)))
    .groupBy(sql`1`)
    .as('s');
  const rows = await tx
    .select({
      groupId: clientGroups.id,
      groupName: clientGroups.groupName,
      shortId: clientGroups.shortId,
      clientId: clientGroups.clientId,
      clientName: clients.name,
      rows: stats.rows,
      tin: stats.tin,
      tout: stats.tout,
      review: stats.review,
      activity: stats.activity,
    })
    .from(clientGroups)
    .leftJoin(clients, eq(clients.id, clientGroups.clientId))
    .leftJoin(stats, eq(stats.groupId, clientGroups.id))
    .where(and(eq(clientGroups.firmId, firmId), sql`${clientGroups.clientId} is not null`))
    .orderBy(clientGroups.groupName, clientGroups.shortId);
  return rows.map((r) => ({
    groupId: r.groupId,
    groupName: r.groupName,
    shortId: r.shortId,
    clientId: r.clientId,
    clientName: r.clientName,
    rows: Number(r.rows ?? 0),
    totalInPaise: Number(r.tin ?? 0),
    totalOutPaise: Number(r.tout ?? 0),
    needsReview: Number(r.review ?? 0),
    activity: Number(r.activity ?? 0),
  }));
}
