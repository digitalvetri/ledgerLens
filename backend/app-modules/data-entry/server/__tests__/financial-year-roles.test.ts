import { beforeAll, describe, expect, it } from 'vitest'
import { and, auditLog, eq, withFirm } from '@ledgerlens/db'
import { startHarness, uid, type ApiResult, type Harness, type Member } from './harness'
import type { Role } from '../../../shared/server/rbac'

/**
 * Financial years in Data entry, by role (ported from AuditOS financial-year-roles.test.ts).
 *
 * AuditOS has five roles; LedgerLens has four. Data entry maps AuditOS's permissions onto them (lib/auth.ts):
 * setting up the books — adding, closing and reopening a year — is Admin and Owner; Staff enter data; Viewers read.
 * So where AuditOS let a Senior Associate add a year, in LedgerLens that is an Admin. Each 403 is the permission.
 */

let h: Harness
let prisma!: Harness['prisma']
let companyId = ''
const who = {} as Record<Role, Member>

/** AuditOS api(): the response body unwrapped from { data }. */
async function api(path: string, as: Member, opts: { method?: string; body?: unknown } = {}): Promise<ApiResult> {
  const r = await h.api(path, { ...opts, as })
  return { status: r.status, body: r.body && typeof r.body === 'object' && 'data' in r.body ? r.body.data : r.body }
}
const C = () => `/api/bookkeeping/companies/${companyId}`

beforeAll(async () => {
  h = await startHarness()
  prisma = h.prisma
  who.owner = h.owner
  who.admin = await h.member('admin')
  who.staff = await h.member('staff')
  who.viewer = await h.member('viewer')
  const client = await h.client('FY Co')
  const r = await api('/api/bookkeeping/companies', who.owner, { method: 'POST', body: { name: uid('FY Books'), books_begin_from: '2025-04-01', client_id: client.id } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  companyId = r.body.id
})

describe('adding a financial year: Admin and above', () => {
  it('Staff and Viewer are refused and nothing is added; an Admin adds it', async () => {
    const before = await prisma.bookkeepingFinancialYear.count({ where: { tallyCompanyId: companyId } })
    for (const role of ['staff', 'viewer'] as const) {
      const r = await api(`${C()}/financial-years`, who[role], { method: 'POST', body: { label: '2026-27', start_date: '2026-04-01', end_date: '2027-03-31' } })
      expect(r.status, role).toBe(403)
    }
    expect(await prisma.bookkeepingFinancialYear.count({ where: { tallyCompanyId: companyId } })).toBe(before)
    const ok = await api(`${C()}/financial-years`, who.admin, { method: 'POST', body: { label: '2026-27', start_date: '2026-04-01', end_date: '2027-03-31' } })
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    // Everyone in the firm can still list them.
    expect((await api(`${C()}/financial-years`, who.viewer)).status).toBe(200)
  })
})

describe('closing and reopening a financial year: Admin and above', () => {
  it('Viewer and Staff cannot close; the Owner closes, an Admin reopens, both audited', async () => {
    const fy = await prisma.bookkeepingFinancialYear.findFirstOrThrow({ where: { tallyCompanyId: companyId, label: '2026-27' } })
    for (const role of ['viewer', 'staff'] as const) {
      expect((await api(`${C()}/financial-years/${fy.id}/close`, who[role], { method: 'PATCH' })).status, role).toBe(403)
    }
    expect((await prisma.bookkeepingFinancialYear.findUniqueOrThrow({ where: { id: fy.id } })).closed).toBe(false)

    const closed = await api(`${C()}/financial-years/${fy.id}/close`, who.owner, { method: 'PATCH' })
    expect(closed.status).toBe(200)
    expect(closed.body.closed).toBe(true)

    for (const role of ['viewer', 'staff'] as const) {
      expect((await api(`${C()}/financial-years/${fy.id}/reopen`, who[role], { method: 'PATCH' })).status, role).toBe(403)
    }
    expect((await prisma.bookkeepingFinancialYear.findUniqueOrThrow({ where: { id: fy.id } })).closed).toBe(true)

    const reopened = await api(`${C()}/financial-years/${fy.id}/reopen`, who.admin, { method: 'PATCH', body: { reason: 'Audit adjustment' } })
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200)
    expect(reopened.body.closed).toBe(false)
    // Both land in the LedgerLens audit log (AuditOS: prisma.auditLog), under the AuditOS action names.
    const actions = (
      await withFirm(h.firmId, (tx) => tx.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.firmId, h.firmId), eq(auditLog.entityId, fy.id))))
    ).map((a) => a.action)
    expect(actions).toEqual(expect.arrayContaining(['tally.fy_closed', 'tally.fy_reopened']))
    // Reopening an open year is a conflict, not a silent success.
    expect((await api(`${C()}/financial-years/${fy.id}/reopen`, who.owner, { method: 'PATCH' })).status).toBe(409)
  })
})
