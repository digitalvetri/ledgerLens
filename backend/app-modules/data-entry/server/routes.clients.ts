/**
 * LedgerLens data the AuditOS screens read from elsewhere in AuditOS:
 *   GET /clients — the firm's clients for the "New company" client picker (AuditOS: /api/clients).
 *   GET /firm    — the firm's name, the default "Prepared by" on a client dashboard.
 */
import { and, asc, clients, eq, firms, isNull } from '@ledgerlens/db'
import type { Router } from './lib/router'
import { handler, ok } from './lib/http'
import { requireSession } from './lib/auth'
import { currentCtx, rawTx } from './lib/prisma'

export function registerDataEntryClientRoutes(router: Router): void {
  router.get('/clients', handler(async (req, res) => {
    requireSession(req)
    const rows = await rawTx()
      .select({ id: clients.id, name: clients.name, code: clients.code })
      .from(clients)
      .where(and(eq(clients.firmId, currentCtx().firmId), isNull(clients.archivedAt)))
      .orderBy(asc(clients.name))
    ok(res, { items: rows.map((c) => ({ id: c.id, company_name: c.name, client_id: c.code ?? '' })) })
  }))
  router.get('/firm', handler(async (req, res) => {
    requireSession(req)
    const [f] = await rawTx().select({ name: firms.name }).from(firms).where(eq(firms.id, currentCtx().firmId))
    ok(res, { name: f?.name ?? '' })
  }))
}
