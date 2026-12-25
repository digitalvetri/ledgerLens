import { z } from 'zod'
import { HttpError, route } from '../../../../../../../shared/server/context'
import { apiOwner } from '../../../../../../../owner/server/owner'
import { deleteOwnerVoucher } from '../../../../../ownerDelete'
import { ownerCaption } from '../../../../../voucherCaption'
import { editOwnerVoucher, getOwnerVoucher } from '../../../../../ownerVouchers'

type Ctx = { params: Promise<{ id: string }> }
const idOf = async ({ params }: Ctx) => {
  const { id } = await params
  if (!z.uuid().safeParse(id).success) throw new HttpError(404, 'No such voucher.')
  return id
}

/** User login: one voucher with its lines. */
export const GET = route(async (_req: Request, ctx: Ctx) => {
  const id = await idOf(ctx)
  return Response.json(await getOwnerVoucher(await apiOwner(), id))
})

/** User login: correct a voucher. */
export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const id = await idOf(ctx)
  const o = await apiOwner('review')
  const b = await req.json()
  // Only the note was changed: the accounts follow it.
  return Response.json((await ownerCaption(o, id, b)) ?? (await editOwnerVoucher(o, id, b)))
})

/** User login: delete a voucher. */
export const DELETE = route(async (_req: Request, ctx: Ctx) => {
  const id = await idOf(ctx)
  await deleteOwnerVoucher(await apiOwner('review'), id)
  return Response.json({ ok: true })
})
