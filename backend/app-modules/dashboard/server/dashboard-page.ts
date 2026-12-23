import 'server-only';
import { heldForFix, inReviewQueue, onLiveClient } from '../../review/server/review-filter';
import {
  and,
  bankLines,
  captures,
  deCapturePostings,
  deCompanies,
  deVouchers,
  isNotNull,
  isNull,
  or,
  shareLinks,
  gt,
  sum,
  clientGroups,
  count,
  desc,
  eq,
  gte,
  lt,
  ne,
  sql,
  transactions,
  waConnections,
} from '@ledgerlens/db';
import { explainedIn } from '@ledgerlens/server/bank-line-explained';
import type { FirmContext } from '../../shared/server/context';
import { usageFor } from '../../settings/server/usage';

/** Dashboard numbers for the period [start, end): captures, review queue, missing proof, live feed, daily volume, WhatsApp, AI usage. */
export async function loadDashboard(c: FirmContext, start: Date, end: Date) {
  const d = await c.db(async (tx) => {
    // Removed (archived) clients are left out of every number here.
    const inPeriod = and(
      eq(transactions.firmId, c.firmId),
      gte(transactions.createdAt, start),
      lt(transactions.createdAt, end),
      onLiveClient(sql`${transactions.clientId}`),
      explainedIn('transactions'), // a pending bank line is no entry
    );
    const [s] = await tx
      .select({
        total: count(),
        auto: sql<number>`count(*) filter (where ${transactions.reviewState} = 'auto_approved')::int`,
        review: sql<number>`count(*) filter (where ${transactions.reviewState} = 'needs_review')::int`,
        unmatched: sql<number>`count(*) filter (where ${transactions.reconState} = 'unmatched')::int`,
        matched: sql<number>`count(*) filter (where ${transactions.reconState} in ('matched', 'manually_matched'))::int`,
        approved: sql<number>`count(*) filter (where ${transactions.reviewState} = 'approved')::int`,
      })
      .from(transactions)
      .where(inPeriod);
    const [allReview] = await tx
      .select({ n: count() })
      .from(transactions)
      .where(and(eq(transactions.firmId, c.firmId), inReviewQueue()));
    // Held off the books until a missing or wrong detail is fixed; not in Review, so Home must say so.
    const [held] = await tx
      .select({ n: count() })
      .from(transactions)
      .where(and(eq(transactions.firmId, c.firmId), heldForFix()));
    // Books & Tally: bank transactions in the period with no proof (not ignored, not matched).
    const [mp] = await tx
      .select({
        n: count(),
        v: sql<string>`coalesce(sum(${bankLines.debitPaise} + ${bankLines.creditPaise}), 0)::bigint`,
      })
      .from(bankLines)
      .where(
        and(
          eq(bankLines.firmId, c.firmId),
          eq(bankLines.matchState, 'unmatched'),
          sql`exists (select 1 from bank_statements bs where bs.id = ${bankLines.statementId} and ${onLiveClient(sql`bs.client_id`)})`,
          gte(bankLines.postedAt, start),
          lt(bankLines.postedAt, end),
        ),
      );
    const feed = await tx
      .select({
        id: captures.id,
        at: captures.createdAt,
        status: captures.status,
        group: clientGroups.groupName,
        amount: transactions.amountPaise,
        review: transactions.reviewState,
        txnId: transactions.id,
      })
      .from(captures)
      .innerJoin(clientGroups, eq(clientGroups.id, captures.clientGroupId))
      .leftJoin(transactions, eq(transactions.captureId, captures.id))
      .where(and(eq(captures.firmId, c.firmId), ne(captures.status, 'not_payment'), onLiveClient(sql`${captures.clientId}`)))
      .orderBy(desc(captures.createdAt))
      .limit(12);
    const daily = await tx.execute(sql`
      select to_char(d, 'YYYY-MM-DD') as day, coalesce(n, 0)::int as n from generate_series(
        (now() at time zone 'Asia/Kolkata')::date - 29, (now() at time zone 'Asia/Kolkata')::date, interval '1 day') d
      left join (select (created_at at time zone 'Asia/Kolkata')::date as day, count(*) n from captures
        where firm_id = ${c.firmId} and created_at > now() - interval '31 days' and status <> 'not_payment'
          and ${onLiveClient(sql`client_id`)} group by 1) x on x.day = d::date
      order by d`);
    const conns = await tx
      .select()
      .from(waConnections)
      .where(eq(waConnections.firmId, c.firmId))
      .orderBy(desc(waConnections.createdAt));
    const [groups] = await tx
      .select({ n: count() })
      .from(clientGroups)
      .where(and(eq(clientGroups.firmId, c.firmId), eq(clientGroups.captureEnabled, true)));
    // Data entry: sure or approved screenshots that are not yet a voucher (nor skipped) in their client's books.
    const [toVoucher] = await tx
      .select({ n: count() })
      .from(transactions)
      .innerJoin(
        deCompanies,
        and(
          eq(deCompanies.clientId, transactions.clientId),
          eq(deCompanies.active, true),
          isNull(deCompanies.deletedAt),
        ),
      )
      .where(
        and(
          eq(transactions.firmId, c.firmId),
          sql`${transactions.reviewState} in ('approved', 'auto_approved')`,
          sql`${transactions.source} in ('screenshot', 'bill', 'text')`,
          ne(transactions.txnStatus, 'failed'),
          sql`not exists (select 1 from ${deCapturePostings} p left join ${deVouchers} v on v.id = p.voucher_id
                where p.transaction_id = ${transactions.id} and p.company_id = ${deCompanies.id}
                  and (p.status = 'skipped' or (p.status = 'posted' and v.id is not null and v.status <> 'cancelled')))`,
        ),
      );
    // Reports: client live links that are on, and how often clients opened them.
    const [links] = await tx
      .select({ n: count(), views: sql<number>`coalesce(${sum(shareLinks.viewCount)}, 0)::int` })
      .from(shareLinks)
      .where(
        and(
          eq(shareLinks.firmId, c.firmId),
          isNull(shareLinks.revokedAt),
          isNotNull(shareLinks.tokenEnc),
          or(isNull(shareLinks.expiresAt), gt(shareLinks.expiresAt, new Date())),
        ),
      );
    const usage = await usageFor(tx, c.firmId);
    return {
      s: s!,
      allReview: allReview!.n,
      held: held!.n,
      missing: { n: mp?.n ?? 0, v: mp?.v ?? '0' },
      feed,
      daily: daily as unknown as { day: string; n: number }[],
      conn: conns[0],
      groups: groups!.n,
      usage,
      toVoucher: toVoucher!.n,
      links: { n: links!.n, views: links!.views },
    };
  });
  return {
    ...d,
    feed: d.feed.map((f) => ({
      id: f.id,
      at: f.at.toISOString(),
      group: f.group,
      amountPaise: f.amount,
      review: f.review,
      status: f.status,
      txnId: f.txnId,
    })),
  };
}
