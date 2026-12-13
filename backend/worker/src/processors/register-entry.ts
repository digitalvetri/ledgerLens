/**
 * A bill that arrives after the register it is listed on: the register already made its entry, so the bill joins that
 * entry (one purchase, one voucher) instead of making a second one.
 */
import { sameAsRegisterRow, type EntryKind } from '@ledgerlens/core/document-entries';
import { and, eq, isNotNull, notInArray, transactions, type withFirm } from '@ledgerlens/db';

type Tx = Parameters<Parameters<typeof withFirm>[1]>[0];
/** How an entry read from an Excel / CSV list is marked (whatever type the file was sorted as). */
export const REGISTER_READ = 'register (no AI)';

/** The live entry a register row made for this bill, or null. */
export async function registerEntryOf(
  tx: Tx, firmId: string, clientId: string,
  b: { kind: EntryKind; billNo: string | null; amountPaise: number | null; partyName: string | null; partyGstin: string | null },
) {
  if (!b.billNo || b.amountPaise == null) return null;
  const rows = await tx.select().from(transactions)
    .where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, clientId), eq(transactions.source, 'bill'), eq(transactions.amountPaise, b.amountPaise), isNotNull(transactions.billNo),
      notInArray(transactions.reviewState, ['rejected', 'duplicate']), eq(transactions.modelUsed, REGISTER_READ)));
  return rows.find((t) => sameAsRegisterRow(b, { ...t, partyGstin: (t.billTax as { partyGstin?: string | null } | null)?.partyGstin ?? null })) ?? null;
}
