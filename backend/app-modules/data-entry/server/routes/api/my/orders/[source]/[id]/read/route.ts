import { z } from 'zod'
import { HttpError, route } from '../../../../../../../../../shared/server/context'
import { apiOwner } from '../../../../../../../../../owner/server/owner'
import { readOwnerOrder } from '../../../../../../../ownerOrders'

/** User login: read the lines of an order that was sent as a file. */
export const POST = route(async (_req: Request, { params }: { params: Promise<{ source: string; id: string }> }) => {
  const { source, id } = await params
  if (source !== 'document' || !z.uuid().safeParse(id).success) throw new HttpError(404, 'No such purchase order.')
  await readOwnerOrder(await apiOwner('review'), id)
  return Response.json({ ok: true })
})
