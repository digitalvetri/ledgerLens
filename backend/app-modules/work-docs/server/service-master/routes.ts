/**
 * SERVICE MASTER — /api/service-master.
 *
 * The firm's standard services, each with its scope of work as individual
 * selectable activities (scope, deliverables, client responsibilities,
 * exclusions, notes). Engagement letters start from these.
 *
 *   GET    /                    list (engagement read); ?include_inactive=1
 *   GET    /:id                 one service
 *   POST   /                    add a service            (firm-wide engagement manage)
 *   PUT    /:id                 replace a service + its activities
 *   DELETE /:id                 remove (soft)
 *   GET    /coverage?client_id= by Service id: the best letter naming that service
 *
 * Editing the master changes letters written AFTER the change only: a letter
 * keeps the text it was written with.
 *
 * LedgerLens: each firm gets the standard services (AuditOS prisma/seed-service-master.ts) on its first read,
 * create-only — once a firm has any service-master row, nothing is seeded again. There is no Workstation service
 * catalogue, so `service_code` links stay empty and /coverage answers by service code.
 */
import { z } from 'zod'
import type { Router } from '../../../data-entry/server/lib/router'
import { ApiError, handler, noContent, ok } from '../../../data-entry/server/lib/http'
import { writeAudit } from '../../../data-entry/server/lib/audit'
import { prisma } from '../../../data-entry/server/lib/prisma'
import { assertCanSeeClient, can, requireSession, requireWorkstation, type Session } from '../lib/auth'
import { mount } from '../lib/mount'
import { scopeWhere } from '../engagement/service'
import { STANDARD_SERVICES } from './seedData'

/* eslint-disable @typescript-eslint/no-explicit-any -- rows come from the Prisma-style layer (untyped, as in data-entry) */

export const ITEM_KINDS = ['scope', 'deliverable', 'responsibility', 'exclusion', 'note'] as const

const INCLUDE = { items: { orderBy: { sortOrder: 'asc' as const } } }
type Row = any
const loadRow = (id: string) => prisma.serviceMaster.findFirst({ where: { id, deletedAt: null }, include: INCLUDE })

export function toApi(r: Row) {
  return {
    id: r.id,
    code: r.code,
    category: r.category,
    name: r.name,
    billing_frequency: r.billingFrequency,
    service_code: r.serviceCode,
    is_active: r.isActive,
    sort_order: r.sortOrder,
    items: r.items.map((i: any) => ({ id: i.id, kind: i.kind, content: i.content, default_selected: i.defaultSelected })),
    updated_at: r.updatedAt,
  }
}

/** The library is the firm's, not one person's: editing it is a partner's call. */
function requireFirmEdit(session: Session) {
  if (!can(session, 'workstation.engagement.manage', 'organisation')) {
    throw ApiError.forbidden('Only a partner can change the service master.')
  }
}

const bodySchema = z.object({
  category: z.string().trim().min(1, 'Give the main service.').max(120),
  name: z.string().trim().min(1, 'Name the service.').max(200),
  billing_frequency: z.string().trim().min(1, 'Give the billing frequency.').max(60),
  service_code: z.string().trim().max(80).nullish(),
  is_active: z.boolean().default(true),
  sort_order: z.number().int().min(0).max(100000).optional(),
  items: z.array(z.object({
    kind: z.enum(ITEM_KINDS),
    content: z.string().trim().min(1, 'An activity cannot be blank.').max(2000),
    default_selected: z.boolean().default(true),
  })).max(200),
})

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data)
  if (!r.success) throw ApiError.badRequest('Check the service.', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })))
  return r.data
}

/** AuditOS checks the code against its Workstation service catalogue; LedgerLens has none, so it is kept as typed. */
async function assertServiceCode(code: string | null | undefined) {
  return code || null
}

/** The standard services, created once per firm (AuditOS seedServiceMaster, create-only). */
async function seedOnce() {
  if ((await prisma.serviceMaster.count()) > 0) return
  for (const [i, s] of STANDARD_SERVICES.entries()) {
    const m = await prisma.serviceMaster.create({
      data: { code: s.code, category: s.category, name: s.name, billingFrequency: s.billingFrequency, serviceCode: null, sortOrder: (i + 1) * 10 },
    })
    await prisma.serviceMasterItem.createMany({
      data: s.items.map((it, j) => ({ masterId: m.id, kind: it.kind, content: it.content, sortOrder: (j + 1) * 10 })),
    })
  }
}

async function replaceItems(masterId: string, items: ReturnType<typeof itemsCreate>) {
  await prisma.serviceMasterItem.deleteMany({ where: { masterId } })
  if (items.length) await prisma.serviceMasterItem.createMany({ data: items.map((i) => ({ ...i, masterId })) })
}

const itemsCreate = (items: z.infer<typeof bodySchema>['items']) =>
  items.map((i, n) => ({ kind: i.kind, content: i.content, defaultSelected: i.default_selected, sortOrder: (n + 1) * 10 }))

export function registerServiceMasterRoutes(router: Router): void {
const serviceMasterRouter = mount(router, '/service-master')

serviceMasterRouter.get('/', handler(async (req, res) => {
  const session = requireSession(req)
  requireWorkstation(session, 'workstation.engagement.read')
  await seedOnce()
  const all = req.query.include_inactive === '1' || req.query.include_inactive === 'true'
  const rows = await prisma.serviceMaster.findMany({
    where: { deletedAt: null, ...(all ? {} : { isActive: true }) },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: INCLUDE,
  })
  ok(res, rows.map(toApi))
}))

/**
 * For each of the client's Workstation services: the best engagement letter
 * that names it — accepted beats sent beats draft. A service no letter names
 * is "none": work should not start until the client has accepted one.
 */
serviceMasterRouter.get('/coverage', handler(async (req, res) => {
  const session = requireSession(req)
  const scope = requireWorkstation(session, 'workstation.engagement.read')
  const clientId = String(req.query.client_id ?? '')
  if (!clientId) throw ApiError.badRequest('client_id is required.')
  await assertCanSeeClient(session, scope, clientId)
  const letters = await prisma.engagementLetter.findMany({
    where: { ...(await scopeWhere(session, scope)), clientId, deletedAt: null, status: { in: ['draft', 'sent', 'accepted'] } },
    select: { id: true, letterCode: true, status: true, acceptedAt: true, serviceScopes: true },
    orderBy: { createdAt: 'desc' },
  })
  const rank: Record<string, number> = { accepted: 3, sent: 2, draft: 1 }
  const best = new Map<string, { status: string; letter_id: string; letter_code: string; accepted_at: Date | null }>()
  for (const l of letters) {
    const scopes = Array.isArray(l.serviceScopes) ? (l.serviceScopes as { service_code?: string | null }[]) : []
    for (const s of scopes) {
      if (!s?.service_code) continue
      const cur = best.get(s.service_code)
      if (!cur || rank[l.status] > rank[cur.status]) {
        best.set(s.service_code, { status: l.status, letter_id: l.id, letter_code: l.letterCode, accepted_at: l.acceptedAt })
      }
    }
  }
  // AuditOS keys this by Workstation Service id; LedgerLens has no service catalogue, so by service code.
  ok(res, Object.fromEntries([...best.entries()].map(([code, b]) => [code, { service_code: code, ...b }])))
}))

serviceMasterRouter.get('/:id', handler(async (req, res) => {
  const session = requireSession(req)
  requireWorkstation(session, 'workstation.engagement.read')
  const row = await loadRow(req.params.id)
  if (!row) throw ApiError.notFound('Service not found.')
  ok(res, toApi(row))
}))

serviceMasterRouter.post('/', handler(async (req, res) => {
  const session = requireSession(req)
  requireWorkstation(session, 'workstation.engagement.manage')
  requireFirmEdit(session)
  const b = parse(bodySchema, req.body)
  const max = await prisma.serviceMaster.aggregate({ _max: { sortOrder: true } })
  const master = await prisma.serviceMaster.create({
    data: {
      code: `SVC_${Date.now().toString(36).toUpperCase()}`,
      category: b.category, name: b.name, billingFrequency: b.billing_frequency,
      serviceCode: await assertServiceCode(b.service_code), isActive: b.is_active,
      sortOrder: b.sort_order ?? (max._max.sortOrder ?? 0) + 10,
      createdBy: session.userId, updatedBy: session.userId,
    },
  })
  await replaceItems(master.id, itemsCreate(b.items))
  const created = await loadRow(master.id)
  await writeAudit({ actorUserId: session.userId, action: 'service_master.create', entityType: 'ServiceMaster', entityId: created.id, after: toApi(created), req })
  ok(res, toApi(created), 201)
}))

serviceMasterRouter.put('/:id', handler(async (req, res) => {
  const session = requireSession(req)
  requireWorkstation(session, 'workstation.engagement.manage')
  requireFirmEdit(session)
  const before = await loadRow(req.params.id)
  if (!before) throw ApiError.notFound('Service not found.')
  const b = parse(bodySchema, req.body)
  const serviceCode = await assertServiceCode(b.service_code)
  await prisma.serviceMaster.update({
    where: { id: before.id },
    data: {
      category: b.category, name: b.name, billingFrequency: b.billing_frequency, serviceCode, isActive: b.is_active,
      ...(b.sort_order !== undefined ? { sortOrder: b.sort_order } : {}),
      updatedBy: session.userId,
    },
  })
  await replaceItems(before.id, itemsCreate(b.items))
  const after = await loadRow(before.id)
  await writeAudit({ actorUserId: session.userId, action: 'service_master.update', entityType: 'ServiceMaster', entityId: after.id, before: toApi(before), after: toApi(after), req })
  ok(res, toApi(after))
}))

serviceMasterRouter.delete('/:id', handler(async (req, res) => {
  const session = requireSession(req)
  requireWorkstation(session, 'workstation.engagement.manage')
  requireFirmEdit(session)
  const before = await loadRow(req.params.id)
  if (!before) throw ApiError.notFound('Service not found.')
  await prisma.serviceMaster.update({ where: { id: before.id }, data: { deletedAt: new Date(), isActive: false, updatedBy: session.userId } })
  await writeAudit({ actorUserId: session.userId, action: 'service_master.delete', entityType: 'ServiceMaster', entityId: before.id, before: toApi(before), req })
  noContent(res)
}))
}
