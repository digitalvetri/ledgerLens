/**
 * Human-readable codes (AuditOS platform/workstation/codes.ts): 'DOC-2026-0001', 'QT-2026-0001', 'EL-2026-0001'.
 * Per firm (RLS) and per year, allocated inside the creating transaction behind a transaction-scoped advisory
 * lock, so two concurrent creates never read the same maximum. Soft-deleted rows count: a code is never reused.
 */
import { currentCtx, lockSequence, prisma } from '../../../data-entry/server/lib/prisma';

type Model = 'workstationDoc' | 'quotation' | 'engagementLetter';

async function nextPerYear(model: Model, field: string, prefix: string, digits = 4): Promise<string> {
  await lockSequence(null, `code:${currentCtx().firmId}:${prefix}`);
  const rows: Record<string, string>[] = await prisma[model].findMany({ where: { [field]: { startsWith: prefix } }, select: { [field]: true } });
  let max = 0;
  for (const r of rows) {
    const tail = String(r[field] ?? '').slice(prefix.length);
    if (!/^\d+$/.test(tail)) continue;
    const n = Number(tail);
    if (n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(digits, '0')}`;
}

/** 'DOC-2026-0001' — per-year, allocated inside the creating transaction. */
export function nextWorkstationDocCode(_tx: unknown, year: number): Promise<string> {
  return nextPerYear('workstationDoc', 'docCode', `DOC-${year}-`);
}

/** 'QT-2026-0001' — AuditOS's default quotation series (prefix 'QT-{YYYY}-', 4 digits). */
export function nextQuotationCode(_tx: unknown, year: number, date?: string): Promise<string> {
  const y = date ? date.slice(0, 4) : String(year);
  return nextPerYear('quotation', 'quotationCode', `QT-${y}-`);
}

/** 'EL-2026-0001' — per-year, allocated inside the creating transaction. */
export function nextEngagementCode(_tx: unknown, year: number): Promise<string> {
  return nextPerYear('engagementLetter', 'letterCode', `EL-${year}-`);
}
