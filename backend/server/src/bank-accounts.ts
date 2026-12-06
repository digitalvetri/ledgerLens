import { normalizeBankName } from '@ledgerlens/core';
import { and, bankAccounts, eq, isNull, sql, type Tx } from '@ledgerlens/db';

export const last4FromMasked = (masked: string | null | undefined): string | null => masked?.match(/(\d{4})\D*$/)?.[1] ?? null;

/** Finds the client's bank account by last 4 digits (or by bank name when no digits are known), creating it if missing. */
/** Same bank? Unknown names never conflict ("Unknown bank" placeholders, missing headers). */
/** The bank's own words: "Vetri Commercial Bank Ltd (Peelamedu)" and "VETRI COMMERCIAL BANK LTD" are one bank. */
const bankCore = (n: string | null | undefined) => (n ?? '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/\b(bank|ltd|limited|of india|co-?op(erative)?|test)\b/g, ' ').replace(/[^a-z]/g, '');
export const sameBank = (a: string | null | undefined, b: string | null | undefined) => {
  const x = normalizeBankName(a);
  const y = normalizeBankName(b);
  if (!x || !y || x === 'unknown' || y === 'unknown' || x === y) return true;
  const cx = bankCore(a), cy = bankCore(b);
  return !!cx && !!cy && (cx === cy || (Math.min(cx.length, cy.length) >= 6 && (cx.startsWith(cy) || cy.startsWith(cx))));
};

/**
 * Finds the client's bank account by bank + last 4 digits (or by bank name when no digits are known), creating it
 * if missing. The same last 4 digits at a different bank is a different account.
 */
export async function ensureBankAccount(
  tx: Tx,
  p: { firmId: string; clientId: string; bankName: string; accountMasked?: string | null; ifsc?: string | null },
): Promise<{ id: string; created: boolean }> {
  const last4 = last4FromMasked(p.accountMasked);
  const rows = await tx
    .select({ id: bankAccounts.id, bankName: bankAccounts.bankName, last4: bankAccounts.last4 })
    .from(bankAccounts)
    .where(and(eq(bankAccounts.firmId, p.firmId), eq(bankAccounts.clientId, p.clientId), eq(bankAccounts.kind, 'bank'), last4 ? eq(bankAccounts.last4, last4) : isNull(bankAccounts.last4)));
  const hit = rows.find((r) => (last4 ? sameBank(r.bankName, p.bankName) : normalizeBankName(r.bankName) === normalizeBankName(p.bankName)));
  if (hit) return { id: hit.id, created: false };
  const [row] = await tx
    .insert(bankAccounts)
    .values({ firmId: p.firmId, clientId: p.clientId, kind: 'bank', bankName: p.bankName, accountMasked: p.accountMasked ?? (last4 ? `XX${last4}` : null), last4, ifsc: p.ifsc ?? null })
    .onConflictDoNothing()
    .returning({ id: bankAccounts.id });
  if (row) return { id: row.id, created: true };
  const [again] = await tx
    .select({ id: bankAccounts.id })
    .from(bankAccounts)
    .where(and(eq(bankAccounts.clientId, p.clientId), eq(bankAccounts.last4, last4!), sql`lower(${bankAccounts.bankName}) = lower(${p.bankName})`));
  return { id: again!.id, created: false };
}

export async function cashAccountId(tx: Tx, firmId: string, clientId: string): Promise<string> {
  const [a] = await tx.select({ id: bankAccounts.id }).from(bankAccounts).where(and(eq(bankAccounts.firmId, firmId), eq(bankAccounts.clientId, clientId), eq(bankAccounts.kind, 'cash')));
  if (a) return a.id;
  const [n] = await tx.insert(bankAccounts).values({ firmId, clientId, kind: 'cash', bankName: 'Cash' }).onConflictDoNothing().returning({ id: bankAccounts.id });
  if (n) return n.id;
  const [b] = await tx.select({ id: bankAccounts.id }).from(bankAccounts).where(and(eq(bankAccounts.clientId, clientId), eq(bankAccounts.kind, 'cash')));
  return b!.id;
}
