/**
 * Engagement letters — /api/work-docs/engagement-letters (AuditOS /api/engagement-letters, same paths).
 * Dropped from AuditOS: the "accepted" notification to employees (LedgerLens has no employee notifications).
 * The PDF is served here to the signed-in member (AuditOS: a signed public link).
 */
import { z } from 'zod'
import type { Router } from '../../../data-entry/server/lib/router'
import { ApiError, handler, noContent, ok } from '../../../data-entry/server/lib/http'
import { writeAudit } from '../../../data-entry/server/lib/audit'
import { can, requireSession, requireWorkstation, type Session } from '../lib/auth'
import { mount } from '../lib/mount'
import { EngagementService, type LetterInput } from './service'
import { streamEngagementPdf } from './pdf'
import { loadFirmLetterhead } from '../letterhead/service'
import { renderPdf } from './pdfOut'

export function registerEngagementRoutes(router: Router): void {
const engagementRouter = mount(router, '/engagement-letters')

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.')

function parse<T extends z.ZodType>(schema: T, data: unknown, message: string): z.infer<T> {
  const r = schema.safeParse(data)
  if (!r.success) {
    throw ApiError.badRequest(message, r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })))
  }
  return r.data
}

function requireManage(session: Session) {
  if (!can(session, 'workstation.engagement.manage', 'self')) {
    throw ApiError.forbidden('You do not have permission to manage engagement letters.')
  }
}

const feeSchema = z.object({
  service: z.string().trim().min(1, 'Name the service.'),
  description: z.string().nullish(),
  frequency: z.string().nullish(),
  amount_paise: z.number().int().min(0),
  billing_basis: z.string().nullish(),
  notes: z.string().nullish(),
})

/** block_config and layout_config are the builder's own shapes — opaque here. */
const letterSchema = z.object({
  client_id: z.string().nullish(),
  lead_id: z.string().nullish(),
  subject: z.string().trim().min(1, 'Give the letter a subject.'),
  letter_date: ISO_DATE,
  effective_from: ISO_DATE.nullish(),
  effective_until: ISO_DATE.nullish(),
  financial_year: z.string().nullish(),
  recipient_snapshot: z.record(z.string(), z.unknown()).nullish(),
  template_id: z.string().optional(),
  block_config: z.array(z.record(z.string(), z.unknown())).nullish(),
  layout_config: z.record(z.string(), z.unknown()).nullish(),
  service_scopes: z.array(z.object({
    code: z.string().max(80),
    name: z.string().max(200),
    category: z.string().max(120).nullish(),
    billing_frequency: z.string().max(60).nullish(),
    service_code: z.string().max(80).nullish(),
    items: z.array(z.object({ kind: z.string().max(20), content: z.string().max(2000) })).max(200),
    extras: z.record(z.string(), z.string().max(4000)).optional(),
  })).max(40).optional(),
  signatory_name: z.string().nullish(),
  signatory_designation: z.string().nullish(),
  client_signatory_name: z.string().nullish(),
  client_signatory_designation: z.string().nullish(),
  fee_items: z.array(feeSchema).default([]),
}).refine(
  (b) => !b.effective_from || !b.effective_until || b.effective_from <= b.effective_until,
  { message: 'Effective until must not be before effective from.', path: ['effective_until'] },
)

function toInput(b: z.infer<typeof letterSchema>): LetterInput {
  return {
    clientId: b.client_id ?? null,
    leadId: b.lead_id ?? null,
    subject: b.subject,
    letterDate: b.letter_date,
    effectiveFrom: b.effective_from ?? null,
    effectiveUntil: b.effective_until ?? null,
    financialYear: b.financial_year ?? null,
    recipientSnapshot: b.recipient_snapshot ?? null,
    templateId: b.template_id,
    blockConfig: b.block_config ?? null,
    layoutConfig: b.layout_config ?? null,
    serviceScopes: b.service_scopes,
    signatoryName: b.signatory_name ?? null,
    signatoryDesignation: b.signatory_designation ?? null,
    clientSignatoryName: b.client_signatory_name ?? null,
    clientSignatoryDesignation: b.client_signatory_designation ?? null,
    feeItems: b.fee_items.map((f) => ({
      service: f.service,
      description: f.description ?? null,
      frequency: f.frequency ?? null,
      amountPaise: f.amount_paise,
      billingBasis: f.billing_basis ?? null,
      notes: f.notes ?? null,
    })),
  }
}

engagementRouter.get('/', handler(async (req, res) => {
  const session = requireSession(req)
  const scope = requireWorkstation(session, 'workstation.engagement.read')
  const q = parse(z.object({
    status: z.string().optional(),
    client_id: z.string().optional(),
    q: z.string().optional(),
    limit: z.coerce.number().optional(),
    offset: z.coerce.number().optional(),
  }), req.query, 'Invalid filters.')
  ok(res, await EngagementService.list(session, scope, {
    status: q.status, clientId: q.client_id, q: q.q, limit: q.limit, offset: q.offset,
  }))
}))

engagementRouter.get('/:id', handler(async (req, res) => {
  const session = requireSession(req)
  const scope = requireWorkstation(session, 'workstation.engagement.read')
  ok(res, await EngagementService.get(session, scope, req.params.id))
}))

engagementRouter.post('/', handler(async (req, res) => {
  const session = requireSession(req)
  const scope = requireWorkstation(session, 'workstation.engagement.manage')
  requireManage(session)
  const body = parse(letterSchema, req.body, 'Invalid engagement letter.')
  const letter = await EngagementService.create(session, scope, toInput(body))
  await writeAudit({ actorUserId: session.userId, action: 'engagement_letter.create', entityType: 'EngagementLetter', entityId: letter.id, after: letter, req })
  ok(res, letter, 201)
}))

engagementRouter.put('/:id', handler(async (req, res) => {
  const session = requireSession(req)
  const scope = requireWorkstation(session, 'workstation.engagement.manage')
  requireManage(session)
  const body = parse(letterSchema, req.body, 'Invalid engagement letter.')
  const before = await EngagementService.get(session, scope, req.params.id)
  const letter = await EngagementService.update(session, scope, req.params.id, toInput(body))
  await writeAudit({ actorUserId: session.userId, action: 'engagement_letter.update', entityType: 'EngagementLetter', entityId: letter.id, before, after: letter, req })
  ok(res, letter)
}))

const STATUS_PATH = { draft: 'reopen', sent: 'send', accepted: 'accept', archived: 'archive' } as const
for (const to of ['draft', 'sent', 'accepted', 'archived'] as const) {
  const path = STATUS_PATH[to]
  engagementRouter.post(`/:id/${path}`, handler(async (req, res) => {
    const session = requireSession(req)
    const scope = requireWorkstation(session, 'workstation.engagement.manage')
    requireManage(session)
    const before = await EngagementService.get(session, scope, req.params.id)
    const letter = await EngagementService.setStatus(session, scope, req.params.id, to)
    await writeAudit({
      actorUserId: session.userId, action: `engagement_letter.${path}`, entityType: 'EngagementLetter',
      entityId: letter.id, before: { status: before.status }, after: { status: letter.status }, req,
    })
    ok(res, letter)
  }))
}

engagementRouter.post('/:id/unarchive', handler(async (req, res) => {
  const session = requireSession(req)
  const scope = requireWorkstation(session, 'workstation.engagement.manage')
  requireManage(session)
  const letter = await EngagementService.unarchive(session, scope, req.params.id)
  await writeAudit({ actorUserId: session.userId, action: 'engagement_letter.unarchive', entityType: 'EngagementLetter', entityId: letter.id, after: { status: letter.status }, req })
  ok(res, letter)
}))

engagementRouter.post('/:id/duplicate', handler(async (req, res) => {
  const session = requireSession(req)
  const scope = requireWorkstation(session, 'workstation.engagement.manage')
  requireManage(session)
  const letter = await EngagementService.duplicate(session, scope, req.params.id)
  await writeAudit({ actorUserId: session.userId, action: 'engagement_letter.duplicate', entityType: 'EngagementLetter', entityId: letter.id, after: { duplicated_from: req.params.id, letter_code: letter.letter_code }, req })
  ok(res, letter, 201)
}))

/** A link to the letter's PDF (served below to the signed-in member). */
engagementRouter.get('/:id/pdf-url', handler(async (req, res) => {
  const session = requireSession(req)
  const scope = requireWorkstation(session, 'workstation.engagement.read')
  const l = await EngagementService.get(session, scope, req.params.id)
  ok(res, { url: `/api/work-docs/engagement-letters/${l.id}/pdf`, expires_at: new Date(Date.now() + 3600_000).toISOString() })
}))

/** The letter as PDF — the same layout the builder shows (classic, or the firm's Word template). */
engagementRouter.get('/:id/pdf', handler(async (req, res) => {
  const session = requireSession(req)
  const scope = requireWorkstation(session, 'workstation.engagement.read')
  const row = await EngagementService.row(session, scope, req.params.id)
  const lh = await loadFirmLetterhead(session.firmId)
  const pdf = await renderPdf((out) => streamEngagementPdf(out, row, lh))
  for (const [k, v] of Object.entries(pdf.headers)) res.setHeader(k, v)
  res.status(200).send(pdf.body)
}))

engagementRouter.delete('/:id', handler(async (req, res) => {
  const session = requireSession(req)
  const scope = requireWorkstation(session, 'workstation.engagement.manage')
  requireManage(session)
  const before = await EngagementService.get(session, scope, req.params.id)
  await EngagementService.remove(session, scope, req.params.id)
  await writeAudit({ actorUserId: session.userId, action: 'engagement_letter.delete', entityType: 'EngagementLetter', entityId: req.params.id, before, req })
  noContent(res)
}))
}
