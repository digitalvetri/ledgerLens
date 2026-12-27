/**
 * Which side a party's account belongs on. The account is opened by whichever paper came first, so a customer the client
 * once bought from can sit under Sundry Creditors. Decided from the whole account, never from the name:
 *   - only sold to → Sundry Debtors; only bought from → Sundry Creditors (money paid ahead stays with its own kind, and
 *     the Balance Sheet shows it as an advance);
 *   - both sold to and bought from → by its balance: it owes the client → Sundry Debtors, it is owed → Sundry Creditors.
 * Only the group of the account changes. No amount moves, no voucher is made, and a group a person chose is kept.
 */
import { sql } from '@ledgerlens/db';
import { ledgerBalances } from './engine/balances';
import { writeAudit } from './lib/audit';
import { currentCtx, prisma, alive, rawTx } from './lib/prisma';

const DEBTORS = 'Sundry Debtors', CREDITORS = 'Sundry Creditors';
export interface PartyMove { ledger: string; from: string; to: string; closingPaise: number }

export function sideOf(sold: boolean, bought: boolean, closingPaise: number): string | null {
  if (sold !== bought) return sold ? DEBTORS : CREDITORS;
  return sold && closingPaise ? (closingPaise > 0 ? DEBTORS : CREDITORS) : null;
}

export async function alignPartySides(companyId: string, actorUserId: string): Promise<PartyMove[]> {
  const { firmId } = currentCtx();
  const groups = await prisma.bookkeepingGroup.findMany({ where: { tallyCompanyId: companyId, name: { in: [DEBTORS, CREDITORS] }, ...alive }, select: { id: true, name: true } });
  const idOf = new Map(groups.map((g) => [g.name, g.id]));
  if (idOf.size !== 2) return [];
  const dealt = (await rawTx().execute(sql`
    select l.id, bool_or(v.voucher_type_code = 'sales' and e.entry_type = 'dr') as sold, bool_or(v.voucher_type_code = 'purchase' and e.entry_type = 'cr') as bought
      from de_ledgers l join de_voucher_entries e on e.ledger_id = l.id join de_vouchers v on v.id = e.voucher_id
     where l.firm_id = ${firmId} and l.company_id = ${companyId} and l.deleted_at is null and l.opening_balance_paise = 0 and v.status = 'active' and v.deleted_at is null
       and l.group_id in (${idOf.get(DEBTORS)!}, ${idOf.get(CREDITORS)!})
       and not exists (select 1 from audit_log a where a.firm_id = l.firm_id and a.entity_id = l.id::text and a.action in ('tally.ledger_created', 'tally.ledger_updated'))
     group by l.id`)) as unknown as { id: string; sold: boolean; bought: boolean }[];
  const seen = new Map(dealt.map((d) => [d.id, d]));
  const moves: PartyMove[] = [];
  for (const b of await ledgerBalances(companyId)) {
    const d = seen.get(b.ledgerId);
    const to = d && sideOf(d.sold, d.bought, b.closingPaise);
    if (!to || to === b.groupName) continue;
    await prisma.bookkeepingLedger.update({ where: { id: b.ledgerId }, data: { groupId: idOf.get(to)! } });
    moves.push({ ledger: b.ledgerName, from: b.groupName, to, closingPaise: b.closingPaise });
    await writeAudit({ actorUserId, action: 'tally.party_side_corrected', entityType: 'TallyLedger', entityId: b.ledgerId, after: { company_id: companyId, name: b.ledgerName, from: b.groupName, to, closing_paise: b.closingPaise } });
  }
  return moves;
}
