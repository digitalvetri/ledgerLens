import { sql } from '@ledgerlens/db';

/**
 * A bank statement is evidence for matching, never an accounting entry. A line no proof was found for is kept as a
 * pending bank transaction (its row has source 'statement'): no voucher, and not in the Ledger, its totals, balances or
 * exports (charges, interest and cash withdrawals too), until something says what it was: a bill it pays, a document or
 * the client's answer (category / party), a person who edited or approved it, or a person who matched or posted that
 * statement line in Books (undoing that match makes it pending again).
 */
export const explainedIn = (t: 'transactions' | 't') => sql<boolean>`(${sql.raw(t)}."source" <> 'statement'
  or ${sql.raw(t)}."reviewed_by" is not null or ${sql.raw(t)}."category" is not null or ${sql.raw(t)}."transfer_id" is not null or ${sql.raw(t)}."bill_kind" is not null
  or nullif(trim(${sql.raw(t)}."party_name"), '') is not null
  or exists (select 1 from bank_lines b join transactions i on i.id = b.transaction_id where b.id = ${sql.raw(t)}."bank_line_id" and b.match_state = 'matched' and i.bill_kind is not null)
  or exists (select 1 from transaction_edits d where d.transaction_id = ${sql.raw(t)}."id" and d.user_id is not null and d.field in ('remarks', 'narration'))
  or exists (select 1 from audit_log a where a.entity = 'transaction' and a.entity_id = ${sql.raw(t)}."id"::text and a.firm_id = ${sql.raw(t)}."firm_id" and a.action = 'transaction.explained')
  or coalesce(${sql.raw(t)}."bank_line_id"::text in (select substr(m.import_batch, 4) from de_bank_statement_lines m
    where m.import_batch like 'bl:%' and m.status = 'matched' and m.matched_by_user_id is not null and m.deleted_at is null), false))`;
