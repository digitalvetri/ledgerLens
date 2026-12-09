/**
 * A short firm-scoped (RLS) transaction with the Prisma-style data layer bound to it — for the tool runner, which
 * works after the request that queued it has returned. One call per database step, so a long conversion never
 * holds a transaction open.
 */
import { withFirm } from '@ledgerlens/db';
import { runWithDb } from '../../../data-entry/server/lib/prisma';

export function inFirm<T>(firmId: string, userId: string, fn: () => Promise<T>): Promise<T> {
  return withFirm(firmId, (tx) => runWithDb({ tx, firmId, userId }, fn), { userId });
}
