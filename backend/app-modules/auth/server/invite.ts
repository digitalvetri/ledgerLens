import 'server-only';
import { cookies } from 'next/headers';
import { appDb, eq, memberships, system, user, withFirm } from '@ledgerlens/db';
import { sha256Hex } from '@ledgerlens/core';
import { audit } from '@ledgerlens/server';
import { FIRM_COOKIE, getSession } from '../../shared/server/context';

/** The invite behind a raw token, or null when it does not exist or has expired. */
export async function lookupInvite(token: string) {
  const inv = await system.inviteLookup(sha256Hex(Buffer.from(token)));
  return !inv || inv.expires_at.getTime() < Date.now() ? null : inv;
}

/**
 * Accepts an invite for the signed-in user: approves the account (an invitation from an organization needs no
 * platform-admin review), activates the membership, audits it and selects that firm.
 */
export async function acceptInvite(token: string): Promise<'invalid' | 'mismatch' | 'joined'> {
  const session = await getSession();
  const i = await lookupInvite(token);
  if (!session || !i) return 'invalid';
  if (i.invite_email.toLowerCase() !== session.user.email.toLowerCase()) return 'mismatch';
  await appDb().update(user).set({ approvalStatus: 'approved' }).where(eq(user.id, session.user.id));
  await withFirm(i.firm_id, async (tx) => {
    await tx.update(memberships).set({ userId: session.user.id, status: 'active', inviteTokenHash: null, inviteExpiresAt: null }).where(eq(memberships.id, i.membership_id));
    await audit(tx, { firmId: i.firm_id, actorUserId: session.user.id, action: 'member.join', entity: 'membership', entityId: i.membership_id, meta: { role: i.role } });
  });
  (await cookies()).set(FIRM_COOKIE, i.firm_id, { httpOnly: true, sameSite: 'lax', path: '/' });
  return 'joined';
}
