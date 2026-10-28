import { periodOf } from '@ledgerlens/core/dates';
import { system } from '@ledgerlens/db';
import { FirmsView, type FirmRow } from './firms-view';

export const metadata = { title: 'Admin · Firms' };
export const dynamic = 'force-dynamic';

export default async function AdminFirms() {
  const rows = (await system.adminFirmOverview(periodOf(new Date(), 'Asia/Kolkata'))) as unknown as FirmRow[];
  return <FirmsView rows={rows.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() }))} />;
}
