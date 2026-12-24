import { route } from '../../../../../../shared/server/context'
import { apiOwner } from '../../../../../../owner/server/owner'
import { listOwnerVouchers } from '../../../../ownerVouchers'

/** User login: the vouchers of their Books (search, type, 50 at a time). */
export const GET = route(async (req: Request) => {
  const o = await apiOwner()
  return Response.json(await listOwnerVouchers(o, Object.fromEntries([...new URL(req.url).searchParams].filter(([, v]) => v !== '')) as never))
})
