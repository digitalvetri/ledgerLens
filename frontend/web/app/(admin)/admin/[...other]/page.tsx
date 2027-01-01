import { redirect } from 'next/navigation';
import { requireSuperAdmin } from '@ledgerlens/modules/admin/server/admin';

/** An admin address that no longer exists (an old tab or bookmark) opens the admin Overview. */
export default async function OldAdminAddress() {
  await requireSuperAdmin();
  redirect('/admin');
}
