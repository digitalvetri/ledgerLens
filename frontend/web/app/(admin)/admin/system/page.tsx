import { databaseHealth } from '@ledgerlens/server/db-health';
import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';
import { loadBackupFiles } from '@ledgerlens/modules/admin/server/backup-files';
import { BackupDocuments } from '@ledgerlens/modules/admin/ui/backup-documents';
import { DatabaseHealthSection } from '@ledgerlens/modules/admin/ui/db-health';

export const metadata = { title: 'Admin · System', robots: { index: false } };
export const dynamic = 'force-dynamic';

export default async function AdminSystemPage() {
  await requireSuperAdmin();
  const [health, backups] = await Promise.all([databaseHealth(), loadBackupFiles()]);
  return (
    <>
      <h1 className="mb-5 text-2xl font-semibold">System</h1>
      <DatabaseHealthSection data={health} />
      <BackupDocuments {...backups} />
    </>
  );
}
