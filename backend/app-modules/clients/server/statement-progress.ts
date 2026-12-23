import { sql, type SQL } from '@ledgerlens/db';
import { UNKNOWN_ACCOUNT, UNKNOWN_PARTY } from '../../ledger/ui/auditos-export';

/**
 * A bank statement's lines and how far each got (json): explained = a live entry carries it (a matched proof or its
 * own statement entry); unexplained = nothing matched it, so its statement entry waits with no voucher; held = its entry waits in Review; unknown = posted only to a "not known" ledger (Suspense A/c,
 * Bank not known yet); posted = in Books on a known ledger. ignored = set aside by a rule (own-account sweep…) with no entry of its own — needs none.
 * Read by the Client Documents list (document-stage.ts decides Read / Matching / Partially reconciled / Posted).
 */
export function statementLinesSql(statementId: SQL): SQL {
  return sql`(select json_build_object(
              'total', count(*),
              'unexplained', count(*) filter (where lt.waiting or (lt.txn is null and not lt.held and lt.match_state <> 'ignored')),
              'ignored', count(*) filter (where lt.txn is null and not lt.held and lt.match_state = 'ignored'),
              'held', count(*) filter (where lt.txn is null and lt.held),
              'unknown', count(*) filter (where lt.txn is not null and lt.unknown),
              'posted', count(*) filter (where lt.txn is not null and lt.posted and not lt.unknown))
            from (select l.id, l.match_state, x.txn, x.held,
                exists (select 1 from transactions t where t.id = x.txn and t.source = 'statement' and t.reviewed_by is null
                  and not exists (select 1 from de_capture_postings p where p.transaction_id = t.id)) as waiting,
                exists (select 1 from de_capture_postings p join de_vouchers v on v.id = p.voucher_id and v.status = 'active'
                  join de_voucher_entries ve on ve.voucher_id = v.id join de_ledgers dl on dl.id = ve.ledger_id
                  where p.transaction_id = x.txn and p.status = 'posted' and dl.name in (${UNKNOWN_PARTY}, ${UNKNOWN_ACCOUNT})) as unknown,
                exists (select 1 from de_capture_postings p join de_vouchers v on v.id = p.voucher_id and v.status = 'active'
                  where p.transaction_id = x.txn and p.status = 'posted') as posted
              from bank_lines l
              cross join lateral (select
                (select t.id from transactions t where (t.bank_line_id = l.id or t.id = l.transaction_id) and t.review_state in ('approved', 'auto_approved') order by t.created_at limit 1) as txn,
                exists (select 1 from transactions t where (t.bank_line_id = l.id or t.id = l.transaction_id) and t.review_state = 'needs_review') as held) x
              where l.statement_id = ${statementId}) lt)`;
}
