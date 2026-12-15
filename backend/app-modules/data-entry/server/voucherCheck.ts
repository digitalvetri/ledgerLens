/**
 * Vouchers already in Books that show one of the mistakes found in the accounting audit. Read only: each is listed
 * with the reason for a person to look at; nothing is corrected, cancelled or posted again.
 */
import { prisma, alive } from './lib/prisma';

export interface VoucherToCheck { id: string; voucher_number: string; date: string; why: string }

export async function vouchersToCheck(companyId: string, range: { from?: string | null; to?: string | null } = {}): Promise<VoucherToCheck[]> {
  const ledgers = await prisma.bookkeepingLedger.findMany({ where: { tallyCompanyId: companyId, ...alive }, select: { id: true, name: true, group: { select: { name: true, nature: true } } } });
  const why = new Map<string, { side?: 'dr' | 'cr'; why: string }>();
  for (const l of ledgers) {
    const n = l.name.toLowerCase(), expense = l.group.nature === 'expenses', income = l.group.nature === 'income';
    if (/^(against|towards)\b/.test(n)) why.set(l.id, { why: `"${l.name}" is not an account: it is words from the message` });
    else if (expense && /\bprepaid\b/.test(n)) why.set(l.id, { why: `${l.name} is booked as an expense; a prepaid is an asset` });
    else if (expense && /\b(payable|outstanding)\b/.test(n)) why.set(l.id, { why: `${l.name} is booked as an expense; it should clear what was owed` });
    else if (expense && /\bsecurity deposit\b/.test(n)) why.set(l.id, { why: `${l.name} is booked as an expense; a deposit is an asset` });
    else if (expense && /^rent$/.test(n)) why.set(l.id, { side: 'cr', why: 'rent received is booked on the rent expense' });
    else if (income && /\b(furniture|machinery|old (machine|computer|vehicle))\b/.test(n)) why.set(l.id, { why: `${l.name} is booked as income; an asset was sold` });
  }
  if (!why.size) return [];
  const lines = await prisma.bookkeepingVoucherEntry.findMany({
    where: { tallyCompanyId: companyId, ledgerId: { in: [...why.keys()] }, voucher: { status: 'active', ...alive, ...(range.from || range.to ? { date: { ...(range.from ? { gte: range.from } : {}), ...(range.to ? { lte: range.to } : {}) } } : {}) } },
    select: { ledgerId: true, entryType: true, voucher: { select: { id: true, voucherNumber: true, voucherTypeCode: true, date: true } } },
  });
  const out = new Map<string, VoucherToCheck>();
  for (const l of lines) {
    const w = why.get(l.ledgerId)!;
    if (w.side && (l.entryType !== w.side || l.voucher.voucherTypeCode !== 'receipt')) continue;
    out.set(l.voucher.id, { id: l.voucher.id, voucher_number: l.voucher.voucherNumber, date: l.voucher.date, why: w.why });
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date));
}
