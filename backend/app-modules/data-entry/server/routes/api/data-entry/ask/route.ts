/**
 * POST /api/data-entry/ask — "Ask client": one WhatsApp message in the client's group asking for proof of Data entry
 * bank statement lines that have none (LedgerLens addition). Same sender, permission ('ask_in_group'), daily limit and
 * audit as the outside Reconcile "Ask for proof in group". Manual click only.
 */
import { z } from 'zod'
import { formatInr } from '@ledgerlens/core/money'
import { and, auditLog, deBankStatementLines, deCompanies, eq, gt, inArray, isNull, sql } from '@ledgerlens/db'
import { apiFirm, HttpError } from '../../../../../../shared/server/context'
import { sendToClientGroup } from '../../../../../../whatsapp/server/wa-send'
import { envelope } from '../../../../lib/dispatch'

const body = z.object({ companyId: z.uuid(), lineIds: z.array(z.uuid()).min(1).max(20) })
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const day = (iso: string) => { const [y, m, d] = iso.split('-'); return `${d} ${MON[Number(m) - 1]} ${y}` }
const amt = (p: number) => formatInr(p).replace(/\.00$/, '').slice(1)
const short = (n: string) => (n.length > 40 ? `${n.slice(0, 40)}…` : n)

export async function POST(req: Request): Promise<Response> {
  try {
    const c = await apiFirm('ask_in_group')
    const parsed = body.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return envelope(400, 'validation', 'companyId and 1–20 lineIds are required.')
    const b = parsed.data
    const { clientId, lines } = await c.db(async (tx) => {
      const [co] = await tx.select({ clientId: deCompanies.clientId }).from(deCompanies)
        .where(and(eq(deCompanies.firmId, c.firmId), eq(deCompanies.id, b.companyId), isNull(deCompanies.deletedAt)))
      const ls = await tx.select().from(deBankStatementLines)
        .where(and(eq(deBankStatementLines.firmId, c.firmId), eq(deBankStatementLines.tallyCompanyId, b.companyId), inArray(deBankStatementLines.id, b.lineIds), isNull(deBankStatementLines.deletedAt)))
      return { clientId: co?.clientId ?? null, lines: ls }
    })
    if (!clientId) throw new HttpError(400, 'This company is not linked to a client, so there is no WhatsApp group to ask in.')
    if (!lines.length) throw new HttpError(404, 'Statement lines not found.')
    // One ask per line per hour: a second click must not send the same request to the client's group again.
    const recent = await c.db((tx) => tx.select({ at: auditLog.createdAt, meta: auditLog.meta }).from(auditLog).where(and(
      eq(auditLog.firmId, c.firmId), eq(auditLog.action, 'wa.ask_for_proof'), gt(auditLog.createdAt, new Date(Date.now() - 3_600_000)),
      sql`${auditLog.meta}->>'companyId' = ${b.companyId}`)))
    const askedIds = new Set(recent.flatMap((r) => ((r.meta as { deLineIds?: string[] }).deLineIds ?? [])))
    const already = lines.filter((l) => askedIds.has(l.id))
    if (already.length === lines.length) throw new HttpError(409, 'Already asked in the last hour — wait for the client to reply.')
    if (already.length) lines.splice(0, lines.length, ...lines.filter((l) => !askedIds.has(l.id)))
    lines.sort((a, z2) => a.date.localeCompare(z2.date))
    const one = (l: (typeof lines)[number]) => `₹${amt(Number(l.debitPaise) || Number(l.creditPaise))} ${Number(l.debitPaise) ? 'paid' : 'received'} on ${day(l.date)} (${short(l.description)})`
    const text = lines.length === 1
      ? `Please send the bill or payment screenshot for ${one(lines[0]!)}.`
      : [`Please send the bill or payment screenshot for these ${lines.length} bank transactions:`, ...lines.map((l, i) => `${i + 1}. ${one(l)}`)].join('\n')
    const r = await sendToClientGroup(c, { clientId, text, action: 'wa.ask_for_proof', entity: 'client', entityId: clientId, meta: { companyId: b.companyId, deLineIds: lines.map((l) => l.id) } })
    return Response.json({ data: { ...r, text } })
  } catch (e) {
    if (e instanceof HttpError) return envelope(e.status, e.status === 401 ? 'unauthenticated' : e.status === 403 ? 'forbidden' : 'ask_failed', e.message)
    console.error('[data-entry/ask]', e)
    return envelope(500, 'internal', 'Something went wrong.')
  }
}
