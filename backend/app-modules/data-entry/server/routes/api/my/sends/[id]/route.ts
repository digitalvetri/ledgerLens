import { z } from 'zod'
import { HttpError, route } from '../../../../../../../shared/server/context'
import { apiOwner } from '../../../../../../../owner/server/owner'
import { deleteOwnerSend } from '../../../../../ownerDelete'

/** User login: delete a photo, file or message they sent, with what it made. */
export const DELETE = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  if (!z.uuid().safeParse(id).success) throw new HttpError(404, 'not found')
  await deleteOwnerSend(await apiOwner('review'), id)
  return Response.json({ ok: true })
})
