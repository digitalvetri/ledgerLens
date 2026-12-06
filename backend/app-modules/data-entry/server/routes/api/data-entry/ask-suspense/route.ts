/**
 * POST /api/data-entry/ask-suspense — "Ask client" on the Books Suspense A/c ledger: ONE WhatsApp message in the
 * client's group listing every entry in Suspense A/c for the period, asking for the bill / proof or who and what it
 * was (LedgerLens addition). The rows are read through the same ledger report the page shows, so the client is asked
 * about exactly what is on screen. Same sender, permission ('ask_in_group'), daily limit and audit as the other
 * "Ask client" buttons. Manual click only. `preview: true` returns the message without sending it.
 */
import { z } from 'zod'
import { formatInr } from '@ledgerlens/core/money'
import { and, auditLog, deCompanies, eq, gt, isNull, sql } from '@ledgerlens/db'
import { apiFirm, clientIp, HttpError } from '../../../../../../shared/server/context'
import { sendToClientGroup } from '../../../../../../whatsapp/server/wa-send'
import { envelope, PREFIX, runRoutes, toReq } from '../../../../lib/dispatch'

const ISO = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const body = z.object({ companyId: z.uuid(), ledgerId: z.uuid(), from: ISO.optional(), to: ISO.optional(), preview: z.boolean().optional() })
/** One message stays far under WhatsApp's ~65k-character text limit at ~100 characters a line. */
const MAX_LINES = 500
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const day = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split('-'); return `${d} ${MON[Number(m) - 1]} ${y}` }
const amt = (p: number) => formatInr(p).replace(/\.00$/, '').slice(1)
const short = (n: string) => (n.length > 40 ? `${n.slice(0, 40)}…` : n)

type Row = { voucher_id: string; date: string; voucher_number: string; particulars: string; narration: string | null; debit_paise: number; credit_paise: number }
type Statement = { ledger: { name: string }; rows: Row[] }

export async function POST(request: Request): Promise<Response> {
  try {
    const c = await apiFirm('ask_in_group')
    const parsed = body.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return envelope(400, 'validation', 'companyId and ledgerId are required.')
    const b = parsed.data

    const space = request.headers.get('x-books-space') === 'auditos' ? 'auditos' : 'data_entry'
    const url = new URL(`${PREFIX}/companies/${b.companyId}/reports/ledger/${b.ledgerId}`, request.url)
    if (b.from) url.searchParams.set('from', b.from)
    if (b.to) url.searchParams.set('to', b.to)
    const req = await toReq(new Request(url, { method: 'GET' }), { userId: c.user.id, firmId: c.firmId, role: c.role, impersonating: c.impersonating, space }, await clientIp())
    if (req instanceof Response) return req

    const { clientId, report } = await c.db(async (tx) => {
      const [co] = await tx.select({ clientId: deCompanies.clientId }).from(deCompanies)
        .where(and(eq(deCompanies.firmId, c.firmId), eq(deCompanies.id, b.companyId), isNull(deCompanies.deletedAt)))
      const res = await runRoutes(tx, req)
      const j = (await res.json().catch(() => null)) as { data?: Statement; error?: { message?: string } } | null
      if (!res.ok || !j?.data) throw new HttpError(res.status === 200 ? 500 : res.status, j?.error?.message ?? 'Could not read this ledger.')
      return { clientId: co?.clientId ?? null, report: j.data }
    })
    if (!/suspense/i.test(report.ledger.name)) throw new HttpError(400, 'Ask client works on the Suspense A/c ledger only.')
    if (!clientId) throw new HttpError(400, 'This company is not linked to a client, so there is no WhatsApp group to ask in.')

    const rows = report.rows.filter((r) => r.debit_paise || r.credit_paise)
    if (!rows.length) throw new HttpError(404, 'Nothing in Suspense A/c in this period.')
    const lines = rows.slice(0, MAX_LINES)
    // Suspense debited = money went out to someone; credited = money came in from someone.
    const one = (r: Row) => {
      const note = (r.narration ?? '').trim()
      return `₹${amt(r.debit_paise || r.credit_paise)} ${r.debit_paise ? 'paid' : 'received'} on ${day(r.date)}${note ? ` (${short(note)})` : ''}`
    }
    const text = lines.length === 1
      ? `Please send the bill / proof, or tell us who this was and what it was for: ${one(lines[0]!)}.`
      : [`Please send the bill / proof, or tell us who and what these ${lines.length} were for:`, ...lines.map((r, i) => `${i + 1}. ${one(r)}`)].join('\n')
    const more = rows.length - lines.length

    if (b.preview) return Response.json({ data: { text, asked: lines.length, more } })

    // A second click within the hour must not send the same list to the client's group again.
    const recent = await c.db((tx) => tx.select({ meta: auditLog.meta }).from(auditLog).where(and(
      eq(auditLog.firmId, c.firmId), eq(auditLog.action, 'wa.ask_suspense'), gt(auditLog.createdAt, new Date(Date.now() - 3_600_000)),
      sql`${auditLog.meta}->>'ledgerId' = ${b.ledgerId}`)))
    const asked = new Set(recent.flatMap((r) => ((r.meta as { voucherIds?: string[] }).voucherIds ?? [])))
    if (lines.every((l) => asked.has(l.voucher_id))) throw new HttpError(409, 'Already asked in the last hour — wait for the client to reply.')

    const r = await sendToClientGroup(c, { clientId, text, action: 'wa.ask_suspense', entity: 'client', entityId: clientId, meta: { companyId: b.companyId, ledgerId: b.ledgerId, voucherIds: lines.map((l) => l.voucher_id) } })
    return Response.json({ data: { ...r, text, asked: lines.length, more } })
  } catch (e) {
    if (e instanceof HttpError) return envelope(e.status, e.status === 401 ? 'unauthenticated' : e.status === 403 ? 'forbidden' : 'ask_failed', e.message)
    console.error('[data-entry/ask-suspense]', e)
    return envelope(500, 'internal', 'Something went wrong.')
  }
}
