import { and, asc, auditLog, eq, inArray } from '@ledgerlens/db'
import { writeAudit } from '../../../data-entry/server/lib/audit'
import { rawTx } from '../../../data-entry/server/lib/prisma'
import type { Req } from '../../../data-entry/server/lib/router'
import { userLabels } from '../../../data-entry/server/lib/userLabel'
import type { Session } from '../lib/auth'

/**
 * Tools audit trail — a thin, typed layer over the LedgerLens append-only
 * audit_log (same transaction as the change, so it commits with it). Every action is namespaced `tools.<event>` and
 * anchored on the ToolDocument it concerns, so the Documents detail drawer
 * can read one document's whole history with a single indexed query.
 *
 * The extra facts (tool, status, metadata) travel in meta.after; the table
 * already carries actor, ip and timestamp. No new table.
 */
export type ToolAuditAction =
  | 'upload'
  | 'conversion_started'
  | 'conversion_completed'
  | 'conversion_failed'
  | 'download'
  | 'preview'
  | 'delete'
  | 'unlock_authorised'
  | 'esign_applied'
  | 'pdf_edited'

export type ToolAuditStatus = 'success' | 'failed' | 'info'

export interface ToolAuditEntry {
  id: string
  action: string
  status: ToolAuditStatus
  tool_id: string | null
  document_id: string | null
  actor: { id: string; label: string } | null
  meta: Record<string, unknown>
  created_at: string
}

export const AuditLogService = {
  async log(input: {
    session: Pick<Session, 'userId'>
    action: ToolAuditAction
    toolId?: string | null
    documentId?: string | null
    jobId?: string | null
    status: ToolAuditStatus
    meta?: Record<string, unknown>
    req?: Req
  }): Promise<void> {
    await writeAudit({
      actorUserId: input.session.userId,
      action: `tools.${input.action}`,
      entityType: 'ToolDocument',
      entityId: input.documentId ?? input.jobId ?? 'none',
      after: {
        tool_id: input.toolId ?? null,
        document_id: input.documentId ?? null,
        job_id: input.jobId ?? null,
        status: input.status,
        ...(input.meta ?? {}),
      },
      req: input.req,
    })
  },

  /** Every entry anchored on this document, oldest first. */
  async forDocument(documentIds: string[]): Promise<ToolAuditEntry[]> {
    if (documentIds.length === 0) return []
    const rows = await rawTx().select().from(auditLog)
      .where(and(eq(auditLog.entity, 'ToolDocument'), inArray(auditLog.entityId, documentIds)))
      .orderBy(asc(auditLog.createdAt))
    const labels = await userLabels([...new Set(rows.map((r) => r.actorUserId).filter((x): x is string => Boolean(x)))])
    return rows.map((r) => {
      const after = ((r.meta as { after?: Record<string, unknown> } | null)?.after ?? {}) as Record<string, unknown>
      const { tool_id, document_id, status, job_id: _job, ...meta } = after
      return {
        id: r.id,
        action: r.action,
        status: (status as ToolAuditStatus) ?? 'info',
        tool_id: (tool_id as string | null) ?? null,
        document_id: (document_id as string | null) ?? r.entityId,
        actor: r.actorUserId ? { id: r.actorUserId, label: labels.get(r.actorUserId) ?? 'Former member' } : null,
        meta,
        created_at: r.createdAt.toISOString(),
      }
    })
  },
}
