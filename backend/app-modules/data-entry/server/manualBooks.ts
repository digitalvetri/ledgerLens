import { and, deCapturePostings, deCompanies, deVouchers, eq, inArray, isNull, sql, transactions } from '@ledgerlens/db';
import { prisma, rawTx } from './lib/prisma';
import { fyFor } from './autoBooks';
import type { Session } from './lib/auth';
import { BookkeepingFinancialYearService } from './services/BookkeepingFinancialYearService';
import { findImportedVoucher } from './services/BookkeepingDataService';

/**
 * After a person imported vouchers: those that came from "Copy to Books" (the voucher key is the entry's short id, and the
 * day agrees) are linked to their entries, so the Ledger shows them in Books and they are not sent again. One already
 * there from an earlier copy is linked too, never one that is another entry's. Runs in the import's own transaction.
 */
export async function linkCopied(firmId: string, companyId: string, userId: string, rows: Record<string, unknown>[], voucherIds: Record<string, string>): Promise<number> {
  const byKey = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) {
    const k = String(r.voucher_key ?? '').trim();
    if (!k) continue;
    const had = byKey.get(k);
    if (had) had.push(r); else byKey.set(k, [r]);
  }
  if (!byKey.size) return 0;
  const tx = rawTx();
  const [co] = await tx.select({ clientId: deCompanies.clientId }).from(deCompanies).where(and(eq(deCompanies.firmId, firmId), eq(deCompanies.id, companyId), isNull(deCompanies.deletedAt)));
  if (!co?.clientId) return 0;
  const cols = { id: transactions.id, shortId: transactions.shortId, transferId: transactions.transferId, day: sql<string>`to_char(${transactions.txnAt} at time zone 'Asia/Kolkata', 'YYYY-MM-DD')` };
  const mine = and(eq(transactions.firmId, firmId), eq(transactions.clientId, co.clientId));
  const found = await tx.select(cols).from(transactions).where(and(mine, inArray(transactions.shortId, [...byKey.keys()])));
  if (!found.length) return 0;
  const transfers = [...new Set(found.flatMap((t) => (t.transferId ? [t.transferId] : [])))];
  const legs = transfers.length ? await tx.select(cols).from(transactions).where(and(mine, inArray(transactions.transferId, transfers))) : [];
  const linked = await tx.select({ txId: deCapturePostings.transactionId, voucherId: deCapturePostings.voucherId, status: deCapturePostings.status, state: deVouchers.status, gone: deVouchers.deletedAt })
    .from(deCapturePostings).leftJoin(deVouchers, eq(deVouchers.id, deCapturePostings.voucherId)).where(eq(deCapturePostings.tallyCompanyId, companyId));
  const done = new Set(linked.filter((p) => p.status === 'skipped' || (p.state && p.state !== 'cancelled' && !p.gone)).map((p) => p.txId));
  const taken = new Set([...linked.flatMap((p) => (p.voucherId ? [p.voucherId] : [])), ...Object.values(voucherIds)]);
  let n = 0;
  for (const t of found) {
    const key = t.shortId.trim();
    const lines = byKey.get(key)!;
    if (done.has(t.id) || String(lines[0]!.date ?? '') !== t.day) continue;
    const voucherId = voucherIds[key] ?? (await findImportedVoucher(companyId, lines, taken));
    if (!voucherId) continue;
    taken.add(voucherId);
    // A bank ↔ cash transfer is one Contra for both of its sides.
    const both = t.transferId && String(lines[0]!.voucher_type ?? '').toLowerCase() === 'contra';
    for (const e of both ? legs.filter((l) => l.transferId === t.transferId) : [t]) {
      if (done.has(e.id)) continue;
      done.add(e.id);
      const set = { status: 'posted', voucherId, error: null, fingerprint: null, auto: false, createdByUserId: userId };
      await tx.insert(deCapturePostings).values({ firmId, tallyCompanyId: companyId, transactionId: e.id, ...set })
        .onConflictDoUpdate({ target: [deCapturePostings.tallyCompanyId, deCapturePostings.transactionId], set: { ...set, updatedAt: new Date() } });
      n++;
    }
  }
  return n;
}

const dayOf = (r: Record<string, unknown>) => String(r.date ?? '').trim();

export interface YearGap { label: string; startDate: string; endDate: string; /** first row (0-based) dated in it */ row: number; /** an entry copied from the Ledger is dated in it */ copied: boolean }

/** The financial years an import's voucher dates need and the company does not have, on or after the day its books begin. */
export async function missingYears(firmId: string, companyId: string, rows: Record<string, unknown>[]): Promise<{ gaps: YearGap[]; early: number; begin: string }> {
  const co = await prisma.bookkeepingCompany.findFirst({ where: { id: companyId }, select: { clientId: true, booksBeginFrom: true, fyBeginMonth: true } });
  if (!co) return { gaps: [], early: -1, begin: '' };
  const years = await prisma.bookkeepingFinancialYear.findMany({ where: { tallyCompanyId: companyId }, select: { startDate: true, endDate: true } });
  const gaps = new Map<string, YearGap & { keys: Map<string, string> }>();
  let early = -1;
  rows.forEach((r, row) => {
    const day = dayOf(r);
    if (!/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(day)) return;
    if (day < co.booksBeginFrom) { if (early < 0) early = row; return; }
    if (years.some((y) => y.startDate <= day && day <= y.endDate)) return;
    const fy = fyFor(day, co.fyBeginMonth);
    const gap = gaps.get(fy.label) ?? { ...fy, row, copied: false, keys: new Map<string, string>() };
    gap.keys.set(String(r.voucher_key ?? '').trim(), day);
    gaps.set(fy.label, gap);
  });
  const keys = [...gaps.values()].flatMap((g) => [...g.keys.keys()]).filter(Boolean);
  if (keys.length && co.clientId) {
    const mine = await rawTx().select({ shortId: transactions.shortId, day: sql<string>`to_char(${transactions.txnAt} at time zone 'Asia/Kolkata', 'YYYY-MM-DD')` })
      .from(transactions).where(and(eq(transactions.firmId, firmId), eq(transactions.clientId, co.clientId), inArray(transactions.shortId, keys)));
    for (const g of gaps.values()) g.copied = mine.some((t) => g.keys.get(t.shortId.trim()) === t.day);
  }
  return { gaps: [...gaps.values()].map(({ keys: _keys, ...g }) => g).sort((a, b) => a.startDate.localeCompare(b.startDate)), early, begin: co.booksBeginFrom };
}

/**
 * "Copy to Books" adds the financial years its entries need, as automatic posting does. Only for real Ledger entries:
 * a date typed wrong in a pasted file never opens a year.
 */
export async function addCopiedYears(session: Session, companyId: string, rows: Record<string, unknown>[]): Promise<string[]> {
  const added: string[] = [];
  for (const g of (await missingYears(session.firmId, companyId, rows)).gaps) {
    if (!g.copied) continue;
    // An odd-shaped year made by hand may overlap it: the import then says which dates have no year.
    const clash = await prisma.bookkeepingFinancialYear.findFirst({
      where: { tallyCompanyId: companyId, OR: [{ label: g.label }, { startDate: { lte: g.endDate }, endDate: { gte: g.startDate } }] }, select: { id: true },
    });
    if (clash) continue;
    await BookkeepingFinancialYearService.create(session, companyId, { label: g.label, startDate: g.startDate, endDate: g.endDate });
    added.push(g.label);
  }
  return added;
}

/** What Validate says about years, one line for each year (not one for each row). */
export async function yearNotes(firmId: string, companyId: string, rows: Record<string, unknown>[], mayAdd: boolean): Promise<{ row: number; message: string; field: string; severity: 'warning' }[]> {
  const { gaps, early, begin } = await missingYears(firmId, companyId, rows);
  const notes = gaps.map((g) => ({
    row: g.row, field: 'date', severity: 'warning' as const,
    message: !g.copied ? `These books have no financial year ${g.label}: vouchers dated in it will not go in.`
      : mayAdd ? `Financial year ${g.label} is not in these books yet: Import will add it.`
        : `These books have no financial year ${g.label}: ask a Senior Associate or a partner to add it first.`,
  }));
  if (early >= 0) notes.push({ row: early, field: 'date', severity: 'warning', message: `These books begin on ${begin}: vouchers dated earlier will not go in.` });
  return notes;
}
