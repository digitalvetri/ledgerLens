import { notFound } from 'next/navigation';
import { loadAdminFirm } from '@ledgerlens/modules/admin/server/admin-pages';
import { FirmDetail } from '@ledgerlens/modules/admin/ui/firm-detail';

export const metadata = { title: 'Admin · Firm' };
export const dynamic = 'force-dynamic';

export default async function AdminFirmPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await loadAdminFirm(id);
  if (!data) notFound();
  return <FirmDetail firm={data.firm} members={data.members} />;
}
