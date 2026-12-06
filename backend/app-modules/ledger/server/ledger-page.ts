import 'server-only';
import { clientGroups, eq } from '@ledgerlens/db';
import type { FirmContext } from '../../shared/server/context';

/** The client a WhatsApp group belongs to (old `/ledger?group=` links), or null. */
export async function clientOfGroup(c: FirmContext, groupId: string): Promise<string | null> {
  const [g] = await c.db((tx) => tx.select({ clientId: clientGroups.clientId }).from(clientGroups).where(eq(clientGroups.id, groupId)));
  return g?.clientId ?? null;
}
