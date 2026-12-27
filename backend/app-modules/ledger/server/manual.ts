/**
 * A client on Manual (clients.books_auto_post = false): what it sends goes to the Ledger only, and a person takes the
 * entries to Books with "Copy to Books". Nothing read from a document writes to Books by itself.
 */
import { and, clients, eq, sql, withFirm, type Tx } from '@ledgerlens/db';
import { explainedIn } from '@ledgerlens/server/bank-line-explained';

/** Kept on a document whose figures belong in Books and not in the Ledger. Turning Manual off finds these again by it. */
export const MANUAL_NOTE = 'Manual is on: not put into Books. Enter it in Books, or turn Manual off';

export async function isManual(firmId: string, clientId: string): Promise<boolean> {
  const [c] = await withFirm(firmId, (tx) => tx.select({ on: clients.booksAutoPost }).from(clients).where(and(eq(clients.firmId, firmId), eq(clients.id, clientId))));
  return c?.on === false;
}

/** The client's Ledger entries with no voucher in its Books (and none skipped by a person), and the days they span (all years, IST). */
export async function notInBooks(tx: Tx, firmId: string, clientId: string): Promise<{ count: number; from: string | null; to: string | null }> {
  const [r] = (await tx.execute(sql`
    select count(*)::int as count,
      to_char(min(t.txn_at at time zone 'Asia/Kolkata'), 'YYYY-MM-DD') as "from", to_char(max(t.txn_at at time zone 'Asia/Kolkata'), 'YYYY-MM-DD') as "to"
      from transactions t
     where t.firm_id = ${firmId} and t.client_id = ${clientId}
       and t.review_state not in ('rejected', 'duplicate', 'needs_review') and t.txn_status <> 'failed'
       and t.amount_paise > 0 and t.txn_at is not null and ${explainedIn('t')}
       and not exists (
         select 1 from de_capture_postings p
           join de_companies co on co.id = p.company_id and co.space = 'auditos' and co.deleted_at is null and co.client_id = t.client_id
           left join de_vouchers v on v.id = p.voucher_id
          where p.transaction_id = t.id and (p.status = 'skipped' or (v.id is not null and v.deleted_at is null and v.status <> 'cancelled')))`)) as unknown as { count: number; from: string | null; to: string | null }[];
  return r!;
}
