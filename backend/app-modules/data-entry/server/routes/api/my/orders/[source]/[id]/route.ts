import { z } from 'zod'
import { HttpError, route } from '../../../../../../../../shared/server/context'
import { apiOwner } from '../../../../../../../../owner/server/owner'
import { convertOwnerOrder, deleteOwnerOrder, getOwnerOrder } from '../../../../../../ownerOrders'

type Ctx = { params: Promise<{ source: string; id: string }> }
const ref = z.object({ source: z.enum(['document', 'voucher']), id: z.uuid() })
const refOf = async ({ params }: Ctx) => {
  const r = ref.safeParse(await params)
  if (!r.success) throw new HttpError(404, 'No such purchase order.')
  return r.data
}

/** User login: one order with what is left on it and the bills made from it. */
export const GET = route(async (_req: Request, ctx: Ctx) => {
  const { source, id } = await refOf(ctx)
  return Response.json(await getOwnerOrder(await apiOwner(), source, id))
})

/** User login: make a purchase invoice from it. */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { source, id } = await refOf(ctx)
  return Response.json(await convertOwnerOrder(await apiOwner('review'), source, id, await req.json()), { status: 201 })
})

/** User login: delete an order written here. */
export const DELETE = route(async (_req: Request, ctx: Ctx) => {
  const { source, id } = await refOf(ctx)
  if (source !== 'voucher') throw new HttpError(400, 'This order came from a file you sent. Delete the file in Send.')
  await deleteOwnerOrder(await apiOwner('review'), id)
  return Response.json({ ok: true })
})
