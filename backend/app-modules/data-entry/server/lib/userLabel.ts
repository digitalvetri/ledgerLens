/** How a member is named on the Audit trail: their name, else their email (LedgerLens `user` table). */
import { inArray, user } from '@ledgerlens/db'
import { rawTx } from './prisma'

export async function userLabels(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const rows = await rawTx().select({ id: user.id, name: user.name, email: user.email }).from(user).where(inArray(user.id, ids))
  return new Map(rows.map((u) => [u.id, u.name?.trim() || u.email]))
}
