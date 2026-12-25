/**
 * POST /api/data-entry/voucher-caption: the narration of a voucher was corrected. Its accounts follow the new words
 * (Capnero addition; Books → Alter voucher, when only the narration was changed).
 */
import { z } from 'zod'
import { apiFirm, HttpError } from '../../../../../../shared/server/context'
import { envelope } from '../../../../lib/dispatch'
import { followCaption } from '../../../../voucherCaption'

const body = z.object({ companyId: z.uuid(), voucherId: z.uuid(), narration: z.string().trim().min(2).max(1000) })

export async function POST(req: Request): Promise<Response> {
  try {
    const c = await apiFirm('review')
    const b = body.safeParse(await req.json().catch(() => null))
    if (!b.success) return envelope(400, 'validation', 'Write in a few words what this was for.')
    return Response.json({ data: await followCaption(c, b.data.companyId, b.data.voucherId, b.data.narration) })
  } catch (e) {
    if (e instanceof HttpError) return envelope(e.status, e.status === 401 ? 'unauthenticated' : e.status === 403 ? 'forbidden' : 'caption_failed', e.message)
    console.error('[data-entry/voucher-caption]', e)
    return envelope(500, 'internal', 'Something went wrong.')
  }
}
