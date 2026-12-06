/**
 * Nightly data health check (owner connection, read-only). Each check returns how many rows are affected and up to
 * 20 sample ids. Pass `firmId` to look at one organization only (tests, support).
 */
import { sql, type Db, type SQL } from '@ledgerlens/db';
import { DB_CHECKS, type DbCheckKey, type DbCheckResult } from '@ledgerlens/server/db-health';

const SAMPLE = 20;
const firmFilter = (col: SQL, firmId?: string) => (firmId ? sql` and ${col} = ${firmId}::uuid` : sql``);

/** Each query returns `id` (and optionally `note`) for every affected row. */
function queries(firmId?: string): Record<DbCheckKey, SQL> {
  return {
    entries_without_client: sql`
      select t.id::text as id from transactions t
      where t.client_id is null and t.review_state not in ('rejected', 'duplicate')${firmFilter(sql`t.firm_id`, firmId)}`,

    proofs_missing_picture: sql`
      select p.id::text as id from entry_proofs p
      where not exists (select 1 from captures c where c.id = p.capture_id)${firmFilter(sql`p.firm_id`, firmId)}`,

    entries_missing_picture: sql`
      select t.id::text as id from transactions t
      where t.capture_id is not null and not exists (select 1 from captures c where c.id = t.capture_id)${firmFilter(sql`t.firm_id`, firmId)}`,

    bank_lines_without_account: sql`
      select l.id::text as id from bank_lines l
      where l.bank_account_id is null${firmFilter(sql`l.firm_id`, firmId)}`,

    // Same account, day, amounts, narration (case/space-insensitive) and balance more than once. Every copy after the
    // first is reported. legacy-* hashes are included on purpose: the unique hash index cannot catch those.
    duplicate_bank_lines: sql`
      select id::text as id from (
        select l.id, row_number() over (
          partition by l.firm_id, l.bank_account_id, l.posted_at::date, l.debit_paise, l.credit_paise,
                       lower(regexp_replace(btrim(l.narration), '\\s+', ' ', 'g')), l.balance_paise
          order by l.created_at, l.id) as rn
        from bank_lines l
        where l.bank_account_id is not null${firmFilter(sql`l.firm_id`, firmId)}
      ) d where d.rn > 1`,

    matched_lines_missing_entry: sql`
      select l.id::text as id from bank_lines l
      left join transactions t on t.id = l.transaction_id
      where l.match_state = 'matched' and (t.id is null or t.review_state in ('rejected', 'duplicate'))${firmFilter(sql`l.firm_id`, firmId)}`,

    // Running balance: in date order each line must satisfy previous balance − debit + credit = balance. Lines on the
    // same day have no reliable order (ids are random), so a line only counts as broken when ALSO no other line of the
    // statement could be its predecessor (or it is the first-day line that follows the opening balance). Reports the statement id, with the first broken line in `note`.
    statements_balance_mismatch: sql`
      with l as (
        select b.id, b.statement_id, b.posted_at, b.debit_paise, b.credit_paise, b.balance_paise, s.opening_balance_paise as opening,
               lag(b.balance_paise) over (partition by b.statement_id order by b.posted_at, b.id) as prev,
               min(b.posted_at::date) over (partition by b.statement_id) as first_day
        from bank_lines b
        join bank_statements s on s.id = b.statement_id and s.parse_status = 'parsed'
        where b.balance_paise is not null${firmFilter(sql`b.firm_id`, firmId)}
      ), bad as (
        select l.* from l
        where l.prev is not null
          and l.prev - l.debit_paise + l.credit_paise <> l.balance_paise
          and not exists (
            select 1 from bank_lines p
            where p.statement_id = l.statement_id and p.id <> l.id and p.balance_paise is not null
              and p.posted_at::date <= l.posted_at::date
              and p.balance_paise = l.balance_paise + l.debit_paise - l.credit_paise)
          -- the first line of the statement follows the opening balance (unknown → accept it as the start)
          and not (l.posted_at::date = l.first_day and (l.opening is null or l.opening - l.debit_paise + l.credit_paise = l.balance_paise))
      )
      select distinct on (statement_id) statement_id::text as id, id::text as note
      from bad order by statement_id, posted_at, id`,
  };
}

export async function runHealthChecks(db: Db, opts: { firmId?: string } = {}): Promise<DbCheckResult[]> {
  const out: DbCheckResult[] = [];
  for (const [key, q] of Object.entries(queries(opts.firmId)) as [DbCheckKey, SQL][]) {
    const [r] = (await db.execute(sql`
      with x as (${q})
      select (select count(*) from x)::int as n,
             coalesce((select json_agg(s) from (select * from x limit ${SAMPLE}) s), '[]'::json) as sample`)) as unknown as {
      n: number;
      sample: { id: string; note?: string | null }[];
    }[];
    const sample = r?.sample ?? [];
    const notes = Object.fromEntries(sample.filter((s) => s.note).map((s) => [s.id, s.note!]));
    out.push({ key, label: DB_CHECKS[key].label, count: r?.n ?? 0, sampleIds: sample.map((s) => s.id), ...(Object.keys(notes).length ? { notes } : {}) });
  }
  return out;
}
