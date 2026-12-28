/**
 * The client's "I have these banks / this is my balance" message (see core bank-setup) applied to its accounts:
 * the bank accounts it names are added (or found), and each balance becomes that account's opening as on the
 * message's day. Same for a firm's WhatsApp group and a User login's Send screen (both reach parse-text).
 * A figure a person typed on the account (Clients) is never replaced; a statement's or cash book's opening is the
 * stronger proof and replaces a message's (see bankOpenings / cash-book).
 */
import type { BankSetupLine } from '@ledgerlens/core/bank-setup';
import { normalizeBankName } from '@ledgerlens/core';
import { and, auditLog, bankAccounts, bankStatements, eq, type Tx } from '@ledgerlens/db';
import { cashAccountId, ensureBankAccount, sameBank } from '@ledgerlens/server';

type Account = typeof bankAccounts.$inferSelect;
export type BankSetupResult = { done: string[]; unclear: string[] };

const rs = (p: number) => `${p < 0 ? '-' : ''}₹${(Math.abs(p) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const label = (a: Pick<Account, 'bankName' | 'last4' | 'kind'>) => (a.kind === 'cash' ? 'Cash' : `${a.bankName}${a.last4 ? ` XX${a.last4}` : ''}`);

/** The client's account a line means, or why it cannot tell. */
function find(accts: Account[], l: BankSetupLine): Account | 'none' | 'many' {
  const banks = accts.filter((a) => a.kind === 'bank' && !a.archivedAt);
  if (l.last4) {
    const hit = banks.filter((a) => (a.last4 ?? a.accountMasked?.match(/(\d{4})\D*$/)?.[1]) === l.last4 && (!l.bank || sameBank(a.bankName, l.bank)));
    if (hit.length === 1) return hit[0]!;
    if (hit.length > 1) return 'many';
    // "SBI 4821" when the client's only SBI account was added without its number (from an earlier message).
    if (l.bank) {
      const named = banks.filter((a) => !a.last4 && normalizeBankName(a.bankName) === normalizeBankName(l.bank));
      if (named.length === 1) return named[0]!;
    }
    return 'none';
  }
  if (l.bank) {
    const named = banks.filter((a) => normalizeBankName(a.bankName) === normalizeBankName(l.bank));
    return named.length === 1 ? named[0]! : named.length ? 'many' : 'none';
  }
  // "balance 45,000" with no bank: only when the client has just one bank account.
  return banks.length === 1 ? banks[0]! : banks.length ? 'many' : 'none';
}

export async function applyBankSetup(tx: Tx, p: { firmId: string; clientId: string; captureId: string; day: string; lines: BankSetupLine[] }): Promise<BankSetupResult> {
  const out: BankSetupResult = { done: [], unclear: [] };
  const now = new Date(); // one time for the whole message: see homeBankId
  for (const l of p.lines) {
    const accts = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.firmId, p.firmId), eq(bankAccounts.clientId, p.clientId)));
    let acct: Account | undefined;
    if (l.kind === 'cash') {
      const id = await cashAccountId(tx, p.firmId, p.clientId);
      acct = (await tx.select().from(bankAccounts).where(eq(bankAccounts.id, id)))[0];
    } else {
      const hit = find(accts, l);
      if (hit === 'many') {
        out.unclear.push(l.bank || l.last4
          ? `More than one ${l.bank ?? ''}${l.last4 ? ` XX${l.last4}` : ''} account: ask the client which one${l.balancePaise != null ? ` has ${rs(l.balancePaise)}` : ''} (add its last 4 digits).`.replace(/\s+/g, ' ')
          : `Balance ${rs(l.balancePaise ?? 0)} without a bank name, and the client has more than one bank account: ask which bank.`);
        continue;
      }
      if (hit === 'none') {
        if (!l.bank) {
          out.unclear.push(l.last4 ? `Account XX${l.last4}: the bank's name is missing. Ask the client which bank.` : `Balance ${rs(l.balancePaise ?? 0)} without a bank name, and no bank account is known yet: ask which bank.`);
          continue;
        }
        const made = await ensureBankAccount(tx, { firmId: p.firmId, clientId: p.clientId, bankName: l.bank, accountMasked: l.last4 ? `XX${l.last4}` : null });
        if (made.created) {
          await tx.insert(auditLog).values({ firmId: p.firmId, actorUserId: null, action: 'bank_account.auto_create', entity: 'bank_account', entityId: made.id, meta: { from: 'message', captureId: p.captureId, bankName: l.bank, last4: l.last4 } });
          out.done.push(`added ${l.bank}${l.last4 ? ` XX${l.last4}` : ''}`);
        }
        acct = (await tx.select().from(bankAccounts).where(eq(bankAccounts.id, made.id)))[0];
      } else {
        acct = hit;
        // Its number was not known: the message gives it.
        if (l.last4 && !hit.last4) {
          const clash = accts.some((a) => a.id !== hit.id && a.last4 === l.last4 && sameBank(a.bankName, hit.bankName));
          if (!clash) await tx.update(bankAccounts).set({ last4: l.last4, accountMasked: hit.accountMasked ?? `XX${l.last4}`, updatedAt: new Date() }).where(eq(bankAccounts.id, hit.id));
        }
      }
    }
    if (!acct || l.balancePaise == null) continue;
    // A figure a person typed (or a cash book's) stands: only an unset opening or a message's own is replaced.
    const unset = Number(acct.openingBalancePaise) === 0 && acct.openingDate == null;
    if (!unset && !acct.openingFromMessage) {
      out.done.push(`${label(acct)} already has its opening ${rs(Number(acct.openingBalancePaise))} — kept`);
      continue;
    }
    await tx.update(bankAccounts).set({ openingBalancePaise: l.balancePaise, openingDate: p.day, openingFromMessage: true, updatedAt: now }).where(eq(bankAccounts.id, acct.id));
    const stmt = acct.kind === 'bank'
      ? (await tx.select({ id: bankStatements.id }).from(bankStatements).where(and(eq(bankStatements.bankAccountId, acct.id), eq(bankStatements.parseStatus, 'parsed'))).limit(1))[0]
      : undefined;
    out.done.push(`${label(acct)} opening ${rs(l.balancePaise)} on ${p.day}${stmt ? ' (its bank statement\'s opening is used instead)' : ''}`);
  }
  return out;
}
