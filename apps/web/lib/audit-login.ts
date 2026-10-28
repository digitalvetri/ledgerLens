import 'server-only';
import { system, withFirm } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';

/** Logins are recorded in the audit log of every firm the user belongs to (§15). */
export async function logLogin(userId: string, ip: string | null) {
  const ms = await system.userMemberships(userId);
  for (const m of ms) {
    await withFirm(m.firm_id, (tx) => audit(tx, { firmId: m.firm_id, actorUserId: userId, action: 'auth.login', entity: 'user', entityId: userId, ip }));
  }
}
