import 'server-only';
import { z } from 'zod';
import { rangeInstants, rangeLabel } from '@ledgerlens/core/periods';
import { and, asc, bankAccounts, bankStatements, clientGroups, clients, eq, isNull, notInArray, sql, transactionEdits, transactions, type Tx } from '@ledgerlens/db';
import { accountLabel, audit, insertEntry, scheduleRetally } from '@ledgerlens/server';
import { explainedIn } from '@ledgerlens/server/bank-line-explained';
import { HttpError } from '../../shared/server/context';
import { billOf, expenseTaxOf } from '../../ledger/ui/auditos-export';
import type { BookAccount, BookEntry, BooksHomeRow, ClientBooks, PendingBankLine, ProofKind } from '@ledgerlens/core/books-model';

/**
 * Books (§5.4): single-entry receipts & payments per client. `transactions` rows are the entries; rejected and
 * duplicate rows never count, and neither does a bank statement line nothing explains yet: it is only listed as pending
 * (`ClientBooks.pending`). All numbers are integer paise.
 */
const LIVE = ['rejected', 'duplicate'] as const;
/**
 * `ledger`: the outside Ledger shows only checked entries — approved in Review, or auto-approved by the AI. An entry
 * waiting in Review (incl. one sent back from Data entry) stays off it until it is approved.
 */
export type BooksOpts = { ledger?: boolean };
const pending = (o: BooksOpts) => (o.ledger ? sql`and ${explainedIn('t')} and t.review_state <> 'needs_review'` : sql`and ${explainedIn('t')}`);
const iso = (d: Date) => d.toISOString();
const num = (v: unknown) => (v == null ? 0 : Number(v));

/** Books home: one row per client for the period. One grouped query per metric (no per-client loops). */
export async function loadBooksHome(tx: Tx, firmId: string, p: { from: string; to: string }, opts: BooksOpts = {}): Promise<BooksHomeRow[]> {
  const { start, end } = rangeInstants(p.from, p.to);
  const s = iso(start);
  const e = iso(end);
  const list = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, firmId), isNull(clients.archivedAt))).orderBy(asc(clients.name));

  const entries = (await tx.execute(sql`
    select t.client_id as id,
      count(*)::int as entries,
      coalesce(sum(t.amount_paise) filter (where t.direction = 'inflow'), 0)::bigint as in_p,
      coalesce(sum(t.amount_paise) filter (where t.direction <> 'inflow'), 0)::bigint as out_p
    from transactions t
    where t.firm_id = ${firmId} and t.client_id is not null and t.amount_paise is not null
      and t.review_state not in ('rejected', 'duplicate') and t.transfer_id is null ${pending(opts)}
      and t.txn_at >= ${s}::timestamptz and t.txn_at < ${e}::timestamptz
    group by t.client_id`)) as unknown as { id: string; entries: number; in_p: string; out_p: string }[];

  const last = (await tx.execute(sql`
    select t.client_id as id, max(greatest(t.created_at, t.updated_at)) as at
    from transactions t
    where t.firm_id = ${firmId} and t.client_id is not null and t.review_state not in ('rejected', 'duplicate')
    group by t.client_id`)) as unknown as { id: string; at: Date | string }[];

  // Bank lines of the period on the client's bank accounts. A line is "matched" when a live, non-cash entry holds it
  // (same rule as the tally report); ignored lines are left out of coverage.
  const lines = (await tx.execute(sql`
    select a.client_id as id,
      count(*) filter (where l.match_state <> 'ignored')::int as counted,
      count(*) filter (where l.match_state = 'ignored')::int as ignored,
      count(*) filter (where l.match_state <> 'ignored' and m.id is not null)::int as matched
    from bank_lines l
    join bank_accounts a on a.id = l.bank_account_id and a.kind = 'bank'
    left join lateral (
      select t.id from transactions t
      left join bank_accounts ta on ta.id = t.account_id
      where t.firm_id = l.firm_id and t.review_state not in ('rejected', 'duplicate') and t.amount_paise is not null and ${explainedIn('t')}
        and t.pay_mode <> 'cash' and coalesce(ta.kind, 'bank') <> 'cash'
        and ((l.match_state = 'matched' and t.id = l.transaction_id)
          or (t.bank_line_id = l.id and t.recon_state in ('matched', 'manually_matched')))
      limit 1
    ) m on true
    where l.firm_id = ${firmId} and l.posted_at >= ${s}::timestamptz and l.posted_at < ${e}::timestamptz
    group by a.client_id`)) as unknown as { id: string; counted: number; ignored: number; matched: number }[];

  const byE = new Map(entries.map((r) => [r.id, r]));
  const byL = new Map(lines.map((r) => [r.id, r]));
  const byA = new Map(last.map((r) => [r.id, r.at]));
  return list.map((c) => {
    const en = byE.get(c.id);
    const ln = byL.get(c.id);
    const at = byA.get(c.id);
    const counted = ln?.counted ?? 0;
    return {
      id: c.id,
      name: c.name,
      entries: en?.entries ?? 0,
      inPaise: num(en?.in_p),
      outPaise: num(en?.out_p),
      lines: counted,
      matchedLines: ln?.matched ?? 0,
      missingProof: counted - (ln?.matched ?? 0),
      coverage: counted ? (ln!.matched / counted) : null,
      lastActivity: at ? new Date(at).toISOString() : null,
    };
  });
}

/** Everything the client books screen needs for one period. */
export async function loadClientBooks(tx: Tx, firmId: string, clientId: string, p: { from: string; to: string }, opts: BooksOpts = {}): Promise<ClientBooks | null> {
  const [client] = await tx.select({ id: clients.id, name: clients.name }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.id, clientId)));
  if (!client) return null;
  const { start, end } = rangeInstants(p.from, p.to);
  const groups = await tx.select({ id: clientGroups.id, name: clientGroups.groupName }).from(clientGroups).where(and(eq(clientGroups.firmId, firmId), eq(clientGroups.clientId, clientId))).orderBy(asc(clientGroups.groupName));
  const accts = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId))).orderBy(asc(bankAccounts.kind), asc(bankAccounts.bankName));
  const cashId = accts.find((a) => a.kind === 'cash')?.id ?? null;
  const kindOf = new Map(accts.map((a) => [a.id, a.kind]));

  const rows = await tx
    .select({
      id: transactions.id,
      shortId: transactions.shortId,
      txnAt: transactions.txnAt,
      amountPaise: transactions.amountPaise,
      direction: transactions.direction,
      partyName: sql<string | null>`coalesce(${transactions.partyName}, case when ${transactions.direction} = 'inflow' then ${transactions.payerName} else ${transactions.payeeName} end)`,
      narration: sql<string | null>`coalesce(${transactions.narration}, ${transactions.remarks})`,
      accountId: transactions.accountId,
      payMode: transactions.payMode,
      reconState: transactions.reconState,
      source: transactions.source,
      groupId: transactions.clientGroupId,
      utr: transactions.utr,
      transferId: transactions.transferId,
      caption: sql<string | null>`coalesce((select nullif(trim(c.caption), '') from captures c where c.id = "transactions"."capture_id"), (select nullif(trim(c.caption), '') from client_documents d join captures c on c.id = d.capture_id where d.id = "transactions"."document_id"))`,
      captionRead: sql<{ purpose?: string | null } | null>`${transactions.extractionRaw}->'caption'`,
      kinds: sql<string[]>`coalesce((select array_agg(p.kind::text order by p.is_primary desc, p.created_at) from entry_proofs p where p.transaction_id = "transactions"."id"), '{}')`,
      billNo: transactions.billNo,
      billKind: transactions.billKind,
      billTax: transactions.billTax,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.firmId, firmId),
        eq(transactions.clientId, clientId),
        notInArray(transactions.reviewState, opts.ledger ? [...LIVE, 'needs_review'] : [...LIVE]),
        sql`${transactions.amountPaise} is not null`,
        explainedIn('transactions'),
        sql`${transactions.txnAt} >= ${iso(start)}::timestamptz and ${transactions.txnAt} < ${iso(end)}::timestamptz`,
      ),
    )
    .orderBy(asc(transactions.txnAt), asc(transactions.createdAt));

  const entries: BookEntry[] = rows.map((r) => {
    const kinds = (r.kinds ?? []) as ProofKind[];
    const isCash = r.payMode === 'cash' || (!!r.accountId && kindOf.get(r.accountId) === 'cash');
    return {
      id: r.id,
      shortId: r.shortId,
      txnAt: r.txnAt!.toISOString(),
      amountPaise: r.amountPaise!,
      direction: r.direction === 'inflow' ? 'in' : 'out',
      partyName: r.partyName,
      narration: r.narration,
      accountId: r.accountId,
      bookAccountId: r.accountId ?? (r.payMode === 'cash' ? cashId : null),
      isCash,
      tally: isCash ? 'cash' : r.reconState === 'matched' || r.reconState === 'manually_matched' ? 'matched' : r.reconState === 'unmatched' ? 'missing' : 'unchecked',
      source: r.source,
      groupId: r.groupId,
      utr: r.utr,
      transferId: r.transferId,
      caption: r.caption,
      ...(r.captionRead ? { purpose: r.captionRead.purpose ?? null } : {}),
      // Entries written before entry_proofs existed still show their own source as a proof.
      proofs: kinds.length ? kinds : r.source !== 'manual' && r.source !== 'statement' && r.source !== 'kanakku' ? [r.source as ProofKind] : [],
      bill: billOf(r),
      expenseTax: expenseTaxOf(r),
    };
  });

  // Bank statement lines with no match and no explanation: shown apart, never part of the entries or balances above.
  const waiting = await tx
    .select({
      id: transactions.id, txnAt: transactions.txnAt, narration: transactions.narration, direction: transactions.direction, amountPaise: transactions.amountPaise, accountId: transactions.accountId, remarks: transactions.remarks,
      asked: sql<boolean>`exists (select 1 from audit_log a where a.firm_id = "transactions"."firm_id" and ((a.action = 'wa.ask_suspense' and a.entity_id = "transactions"."client_id"::text and a.meta->'txIds' ? "transactions"."id"::text)
        or (a.action = 'wa.ask_in_group' and a.entity = 'transaction' and a.entity_id = "transactions"."id"::text)))`,
    })
    .from(transactions)
    .where(and(
      eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'statement'), notInArray(transactions.reviewState, [...LIVE]),
      sql`${transactions.amountPaise} is not null`, sql`not ${explainedIn('transactions')}`,
      sql`${transactions.txnAt} >= ${iso(start)}::timestamptz and ${transactions.txnAt} < ${iso(end)}::timestamptz`,
    ))
    .orderBy(asc(transactions.txnAt), asc(transactions.createdAt));
  const pendingLines: PendingBankLine[] = waiting.map((r) => ({
    id: r.id, txnAt: r.txnAt!.toISOString(), description: r.narration ?? '', direction: r.direction === 'inflow' ? 'in' : 'out', amountPaise: r.amountPaise!, accountId: r.accountId,
    // A suggestion (what it may pay) waits for a person's yes; else the client was asked; else nothing is known yet.
    status: r.remarks?.trim() ? 'confirmation' : r.asked ? 'clarification' : 'unmatched', suggestion: r.remarks?.trim() || null,
  }));

  // Opening balance: from the account, else the first statement's opening (counting entries from that statement on).
  const firstStmts = accts.length
    ? ((await tx.execute(sql`
        select distinct on (s.bank_account_id) s.bank_account_id as id, s.opening_balance_paise as opening, s.period_start as since
        from bank_statements s
        where s.firm_id = ${firmId} and s.client_id = ${clientId} and s.bank_account_id is not null and s.parse_status = 'parsed'
        order by s.bank_account_id, s.period_start asc nulls last`)) as unknown as { id: string; opening: string | null; since: Date | string | null }[])
    : [];
  const first = new Map(firstStmts.map((r) => [r.id, r]));
  const openings = accts.map((a) => {
    const fromAccount = a.openingDate != null || a.openingBalancePaise !== 0 || a.kind === 'cash';
    const st = first.get(a.id);
    const since = fromAccount ? (a.openingDate ? new Date(`${a.openingDate}T00:00:00+05:30`) : null) : st?.since ? new Date(st.since) : null;
    return { id: a.id, opening: fromAccount ? a.openingBalancePaise : num(st?.opening), since, source: fromAccount ? 'account' : st ? 'statement' : 'none' };
  });

  // Brought forward = opening + every live entry on the account from the opening date up to the period start.
  const bf = accts.length
    ? ((await tx.execute(sql`
        with o as (select * from jsonb_to_recordset(${JSON.stringify(openings.map((o) => ({ id: o.id, since: o.since?.toISOString() ?? null })))}::jsonb) as x(id uuid, since timestamptz))
        select o.id, coalesce(sum(case when t.direction = 'inflow' then t.amount_paise else -t.amount_paise end), 0)::bigint as net
        from o
        join transactions t on t.firm_id = ${firmId} and t.client_id = ${clientId}
          and coalesce(t.account_id, case when t.pay_mode = 'cash' then ${cashId}::uuid end) = o.id
          and t.review_state not in ('rejected', 'duplicate') and t.amount_paise is not null ${pending(opts)}
          and t.txn_at < ${iso(start)}::timestamptz and (o.since is null or t.txn_at >= o.since)
        group by o.id`)) as unknown as { id: string; net: string }[])
    : [];
  const bfBy = new Map(bf.map((r) => [r.id, num(r.net)]));

  // Bank statement closing for the same end date: latest line balance on or before the period end, else the latest
  // statement closing that ends by then.
  const bankIds = accts.filter((a) => a.kind === 'bank').map((a) => a.id);
  const lineBal = bankIds.length
    ? ((await tx.execute(sql`
        select distinct on (l.bank_account_id) l.bank_account_id as id, l.balance_paise as bal, l.posted_at as at
        from bank_lines l
        where l.firm_id = ${firmId} and l.bank_account_id in (${sql.join(bankIds.map((id) => sql`${id}::uuid`), sql`, `)})
          and l.balance_paise is not null and l.posted_at < ${iso(end)}::timestamptz
        order by l.bank_account_id, l.posted_at desc, l.created_at desc`)) as unknown as { id: string; bal: string; at: Date | string }[])
    : [];
  const stmtBal = bankIds.length
    ? ((await tx.execute(sql`
        select distinct on (s.bank_account_id) s.bank_account_id as id, s.closing_balance_paise as bal, s.period_end as at
        from bank_statements s
        where s.firm_id = ${firmId} and s.client_id = ${clientId} and s.bank_account_id is not null and s.closing_balance_paise is not null
          and s.period_end is not null and s.period_end < ${iso(end)}::timestamptz
        order by s.bank_account_id, s.period_end desc`)) as unknown as { id: string; bal: string; at: Date | string }[])
    : [];
  const stmtCount = bankIds.length
    ? await tx
        .select({ id: bankStatements.bankAccountId, n: sql<number>`count(*)::int` })
        .from(bankStatements)
        .where(and(eq(bankStatements.firmId, firmId), eq(bankStatements.clientId, clientId)))
        .groupBy(bankStatements.bankAccountId)
    : [];
  const lb = new Map(lineBal.map((r) => [r.id, r]));
  const sb = new Map(stmtBal.map((r) => [r.id, r]));
  const sc = new Map(stmtCount.map((r) => [r.id, r.n]));

  const accounts: BookAccount[] = accts.map((a) => {
    const o = openings.find((x) => x.id === a.id)!;
    const bal = lb.get(a.id) ?? sb.get(a.id);
    return {
      id: a.id,
      kind: a.kind,
      label: accountLabel(a),
      bankName: a.bankName,
      archived: !!a.archivedAt,
      openingPaise: o.opening,
      openingSource: o.source as BookAccount['openingSource'],
      openingSince: o.since ? new Date(o.since.getTime() + 330 * 60_000).toISOString().slice(0, 10) : null,
      broughtForwardPaise: o.opening + (bfBy.get(a.id) ?? 0),
      statements: sc.get(a.id) ?? 0,
      bankClosing: bal ? { paise: num(bal.bal), at: new Date(bal.at).toISOString() } : null,
    };
  });

  return { client, groups, accounts, entries, pending: pendingLines, period: p };
}

/** Manual entry (§5.4 "Add entry"). */
export const manualEntrySchema = z.object({
  clientId: z.uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date'),
  amountPaise: z.number().int().positive('Enter an amount above ₹0').max(1e13),
  direction: z.enum(['in', 'out']),
  partyName: z.string().trim().max(200).optional().nullable(),
  accountId: z.uuid().nullable().optional(),
  note: z.string().trim().max(500).optional().nullable(),
});
export type ManualEntryInput = z.infer<typeof manualEntrySchema>;

export async function addManualEntry(tx: Tx, firmId: string, userId: string, input: ManualEntryInput, opts: { selfApprove?: boolean } = {}) {
  // Maker-checker: an entry typed by staff waits for another person's approval; the owner's goes straight in.
  const selfApprove = opts.selfApprove ?? true;
  const v = manualEntrySchema.parse(input);
  const [client] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.id, v.clientId)));
  if (!client) throw new HttpError(404, 'Client not found');
  let kind: 'bank' | 'cash' | null = null;
  if (v.accountId) {
    const [a] = await tx.select({ kind: bankAccounts.kind }).from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, v.clientId), eq(bankAccounts.id, v.accountId)));
    if (!a) throw new HttpError(400, 'That account does not belong to this client');
    kind = a.kind;
  }
  const groups = await tx.select({ id: clientGroups.id }).from(clientGroups).where(and(eq(clientGroups.firmId, firmId), eq(clientGroups.clientId, v.clientId)));
  const txnAt = new Date(`${v.date}T12:00:00+05:30`);
  if (Number.isNaN(txnAt.getTime())) throw new HttpError(400, 'Pick a valid date');
  const id = await insertEntry(
    tx,
    {
      firmId,
      clientId: v.clientId,
      clientGroupId: groups.length === 1 ? groups[0]!.id : null,
      captureId: null,
      source: 'manual',
      reviewState: selfApprove ? 'approved' : 'needs_review',
      reviewedBy: selfApprove ? userId : null,
      reviewedAt: selfApprove ? new Date() : null,
      amountPaise: v.amountPaise,
      txnAt,
      direction: v.direction === 'in' ? 'inflow' : 'outflow',
      txnStatus: 'success',
      partyName: v.partyName || null,
      narration: v.note || null,
      accountId: v.accountId ?? null,
      accountSource: v.accountId ? 'manual' : 'auto',
      payMode: kind === 'cash' ? 'cash' : 'unknown',
      fieldConfidence: { amount: 1, txn_datetime: 1 },
    },
    null,
  );
  // The maker is recorded like an edit, so the Review approval check knows who typed it.
  await tx.insert(transactionEdits).values({ firmId, transactionId: id, userId, field: 'created', oldValue: null, newValue: String(v.amountPaise) });
  await audit(tx, { firmId, actorUserId: userId, action: 'entry.manual_add', entity: 'transaction', entityId: id, meta: { clientId: v.clientId, amountPaise: v.amountPaise, direction: v.direction, accountId: v.accountId ?? null } });
  await scheduleRetally(tx, firmId, v.clientId, txnAt, 'manual entry');
  return { id };
}

/**
 * Empty-period hint: when the chosen period has no entries but older ones exist, the month of the latest entry
 * before the period (IST), so the list can offer "show data from Nov 2026?".
 */
export async function latestDataHint(tx: Tx, firmId: string, p: { from: string }, opts: BooksOpts = {}): Promise<{ from: string; to: string; label: string } | null> {
  const { start } = rangeInstants(p.from, p.from);
  const rows = (await tx.execute(sql`
    select to_char(max(txn_at) at time zone 'Asia/Kolkata', 'YYYY-MM') as m
    from transactions t where t.firm_id = ${firmId} and t.txn_at < ${start.toISOString()}::timestamptz and t.review_state not in ('rejected', 'duplicate') ${pending(opts)}`)) as unknown as { m: string | null }[];
  const m = rows[0]?.m;
  if (!m) return null;
  const [y, mo] = m.split('-').map(Number) as [number, number];
  const from = `${m}-01`;
  const to = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  return { from, to, label: rangeLabel(from, to) };
}
