import 'server-only';
import { and, asc, deCompanies, deFinancialYears, eq, firms, inArray, isNull, sql, withFirm } from '@ledgerlens/db';
import { runWithDb, prisma } from './lib/prisma';
import { renderClientDashboard } from './services/BookkeepingClientReportService';
import type { ShareLink } from '../../reports/server/share-access';

const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

/**
 * The client's live link shows their Data entry Client dashboard: the books of the company kept for that client,
 * for the financial year that holds today (else the latest one). Always current — built on every open.
 * Null when no company is kept for the client yet.
 */
export async function clientDashboardHtml(l: ShareLink): Promise<string | null> {
  if (!l.clientId) return null;
  return withFirm(l.firmId, async (tx) => {
    const [co] = await tx
      .select({ id: deCompanies.id })
      .from(deCompanies)
      .where(and(eq(deCompanies.firmId, l.firmId), eq(deCompanies.clientId, l.clientId!), eq(deCompanies.active, true), inArray(deCompanies.space, ['auditos', 'data_entry']), isNull(deCompanies.deletedAt)))
      // the Books kept from the client's documents first, then a data-entry company
      .orderBy(sql`${deCompanies.space} = 'auditos' desc`, asc(deCompanies.createdAt))
      .limit(1);
    if (!co) return null;
    const fys = await tx.select().from(deFinancialYears).where(eq(deFinancialYears.tallyCompanyId, co.id)).orderBy(asc(deFinancialYears.startDate));
    if (!fys.length) return null;
    const d = today();
    const fy = fys.find((f) => f.startDate <= d && d <= f.endDate) ?? fys[fys.length - 1]!;
    const [f] = await tx.select({ name: firms.name }).from(firms).where(eq(firms.id, l.firmId));
    return runWithDb({ tx, firmId: l.firmId, userId: null }, () =>
      renderClientDashboard(prisma, { companyId: co.id, financialYearId: fy.id, from: fy.startDate, to: fy.endDate, preparedBy: f?.name ?? '', firmContact: null }),
    );
  });
}
