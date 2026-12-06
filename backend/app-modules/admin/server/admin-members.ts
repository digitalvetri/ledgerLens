import 'server-only';
import { and, eq, memberships, ne, type Tx } from '@ledgerlens/db';
import { HttpError } from '../../shared/server/context';

/** A firm must always keep at least one active owner. */
export async function assertAnotherOwner(tx: Tx, firmId: string, exceptMembershipId: string) {
  const others = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.firmId, firmId), eq(memberships.role, 'owner'), eq(memberships.status, 'active'), ne(memberships.id, exceptMembershipId)));
  if (!others.length) throw new HttpError(409, 'A firm needs at least one owner. Make someone else owner first.');
}
