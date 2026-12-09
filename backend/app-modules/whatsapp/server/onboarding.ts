import 'server-only';
import { desc, eq, waConnections } from '@ledgerlens/db';
import type { FirmContext } from '../../shared/server/context';
import { loadGroupMapping } from './groups';

/** Onboarding: the firm's latest WhatsApp connection and its group → client mapping. */
export async function loadOnboarding(c: FirmContext) {
  const { conn, mapping } = await c.db(async (tx) => {
    const [w] = await tx.select().from(waConnections).where(eq(waConnections.firmId, c.firmId)).orderBy(desc(waConnections.createdAt)).limit(1);
    return { conn: w ?? null, mapping: await loadGroupMapping(tx, c.firmId) };
  });
  return { conn: conn ? { id: conn.id, status: conn.status, phoneNumber: conn.phoneNumber, lastSeenAt: conn.lastSeenAt?.toISOString() ?? null, qr: conn.lastQr } : null, mapping };
}
