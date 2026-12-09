/**
 * One set of party names (LedgerLens addition; not in AuditOS).
 *
 * The Data entry company's party ledgers — those under Sundry Debtors or Sundry Creditors — are the master names for
 * its client. The outside Ledger, Bookkeeping, Statements, Reconcile and the client report all show an entry's
 * `transactions.party_name`, so that field follows the ledger:
 *  - a screenshot posted to a party ledger takes the ledger's name;
 *  - renaming a party ledger renames every outside entry posted to it.
 * Each change is an ordinary `transaction_edits` row, so the name read from the picture stays in the entry's history.
 * Expense / bank / tax ledgers never touch the outside names (the outside Ledger has no such accounts).
 */
import { sql, transactionEdits, transactions, and, eq } from '@ledgerlens/db'
import { currentCtx, rawTx } from './lib/prisma'

/** True when the ledger sits (directly or through sub-groups) under Sundry Debtors or Sundry Creditors. */
export async function isPartyLedger(companyId: string, ledgerId: string): Promise<boolean> {
  const rows = (await rawTx().execute(sql`
    with recursive up as (
      select g.id, g.name, g.parent_group_id from de_ledgers l join de_groups g on g.id = l.group_id
       where l.id = ${ledgerId} and l.company_id = ${companyId}
      union all
      select g.id, g.name, g.parent_group_id from de_groups g join up on g.id = up.parent_group_id
    )
    select 1 from up where name in ('Sundry Debtors', 'Sundry Creditors') limit 1`)) as unknown as unknown[]
  return rows.length > 0
}

/** Sets an outside entry's party name, recording the old one in its edit history. Returns true if it changed. */
export async function setOutsideParty(transactionId: string, name: string, userId: string | null): Promise<boolean> {
  const firmId = currentCtx().firmId
  const [t] = await rawTx().select({ partyName: transactions.partyName }).from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.id, transactionId)))
  if (!t || t.partyName === name) return false
  await rawTx().update(transactions).set({ partyName: name }).where(and(eq(transactions.firmId, firmId), eq(transactions.id, transactionId)))
  await rawTx().insert(transactionEdits).values({ firmId, transactionId, userId, field: 'partyName', oldValue: t.partyName, newValue: name })
  return true
}

/** After a screenshot is posted: if it went to a party ledger, the outside entry takes that ledger's name. */
export async function syncPostedParty(companyId: string, transactionId: string, ledgerId: string | null, userId: string): Promise<void> {
  if (!ledgerId || !(await isPartyLedger(companyId, ledgerId))) return
  const [l] = (await rawTx().execute(sql`select name from de_ledgers where id = ${ledgerId} and company_id = ${companyId}`)) as unknown as { name: string }[]
  if (l) await setOutsideParty(transactionId, l.name, userId)
}

/** After a party ledger is renamed: every outside entry posted to it (voucher not cancelled) takes the new name. */
export async function syncRenamedLedger(companyId: string, ledgerId: string, userId: string): Promise<number> {
  if (!(await isPartyLedger(companyId, ledgerId))) return 0
  const rows = (await rawTx().execute(sql`
    select p.transaction_id, l.name from de_capture_postings p
      join de_ledgers l on l.id = p.ledger_id
      join de_vouchers v on v.id = p.voucher_id and v.status <> 'cancelled' and v.deleted_at is null
     where p.company_id = ${companyId} and p.ledger_id = ${ledgerId} and p.status = 'posted'`)) as unknown as { transaction_id: string; name: string }[]
  let n = 0
  for (const r of rows) if (await setOutsideParty(r.transaction_id, r.name, userId)) n++
  return n
}

/** The party ledger names of the Data entry company linked to a client (for the outside party pick list). */
export async function partyLedgerNames(clientId: string): Promise<string[]> {
  const firmId = currentCtx().firmId
  const rows = (await rawTx().execute(sql`
    with recursive parties as (
      select g.id, g.company_id from de_groups g join de_companies c on c.id = g.company_id
       where c.firm_id = ${firmId} and c.client_id = ${clientId} and c.deleted_at is null
         and g.name in ('Sundry Debtors', 'Sundry Creditors') and g.deleted_at is null
      union all
      select g.id, g.company_id from de_groups g join parties p on g.parent_group_id = p.id where g.deleted_at is null
    )
    select distinct l.name from de_ledgers l join parties p on p.id = l.group_id
     where l.deleted_at is null
     order by l.name`)) as unknown as { name: string }[]
  return rows.map((r) => r.name)
}
