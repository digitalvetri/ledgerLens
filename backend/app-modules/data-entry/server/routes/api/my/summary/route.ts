import { route } from '../../../../../../shared/server/context'
import { apiOwner } from '../../../../../../owner/server/owner'
import { ownerSummary } from '../../../../ownerBooks'

/** User login: Home screen figures from their Books. */
export const GET = route(async () => {
  const o = await apiOwner()
  return Response.json(await o.db((tx) => ownerSummary(tx, o.firmId, o.user.id, o.clientId)))
})
