import { z } from 'zod'
import { HttpError, route } from '../../../../../../../../shared/server/context'
import { apiOwner } from '../../../../../../../../owner/server/owner'
import { answerKanakku } from '../../../../../../ownerKanakku'

/** User login: answer a question about something Kanakku sent. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  if (!z.uuid().safeParse(id).success) throw new HttpError(404, 'not found')
  await answerKanakku(await apiOwner('review'), id, await req.json())
  return Response.json({ ok: true })
})
