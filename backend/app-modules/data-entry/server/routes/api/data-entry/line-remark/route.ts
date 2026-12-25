/**
 * POST /api/data-entry/line-remark: say in a few words what an unmatched bank statement line was. Its voucher is posted
 * and matched to the line at once (Capnero addition; Banking → Statement → "Remark").
 */
import { z } from 'zod'
import { apiFirm, HttpError } from '../../../../../../shared/server/context'
import { envelope } from '../../../../lib/dispatch'
import { remarkBankLine } from '../../../../bankLineRemark'

const body = z.object({ companyId: z.uuid(), lineId: z.uuid(), remark: z.string().trim().min(2).max(200) })

export async function POST(req: Request): Promise<Response> {
  try {
    const c = await apiFirm('review')
    const b = body.safeParse(await req.json().catch(() => null))
    if (!b.success) return envelope(400, 'validation', 'Write in a few words what this was for.')
    return Response.json({ data: await remarkBankLine(c, b.data.companyId, b.data.lineId, b.data.remark) })
  } catch (e) {
    if (e instanceof HttpError) return envelope(e.status, e.status === 401 ? 'unauthenticated' : e.status === 403 ? 'forbidden' : 'remark_failed', e.message)
    console.error('[data-entry/line-remark]', e)
    return envelope(500, 'internal', 'Something went wrong.')
  }
}
