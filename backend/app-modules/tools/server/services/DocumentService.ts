import crypto from 'node:crypto'
import { deleteObjects, getObject, headObject, putObject } from '@ledgerlens/server'
import { prisma, alive } from '../../../data-entry/server/lib/prisma'
import { ApiError } from '../../../data-entry/server/lib/http'
import { userLabels } from '../../../data-entry/server/lib/userLabel'
import { can, type Session } from '../lib/auth'
import { sanitizeFilename } from '../lib/files'
import { CONVERTER_TOOL_IDS } from '../converterFiles'

/**
 * DocumentService — the one place a ToolDocument row is created, read,
 * downloaded or deleted (ported from the source project). Bytes go to the
 * Capnero object storage under a firm-prefixed key, never a path.
 *
 * Scope: a caller with `tools.documents.read` at organisation scope (Admin,
 * Owner) sees the whole firm's documents; anyone else sees only their own.
 * Every read path folds that into the `where`, and every query runs inside
 * the firm's RLS transaction, so another firm's document is unreachable.
 */
export interface SignedLink { url: string; expires_at: string }

export type DocumentKind = 'input' | 'output'
export type DocumentStatus = 'processing' | 'completed' | 'failed'

export interface DocumentFilters {
  /** Whose Documents page: the Book converter's files, or (default) the tools' own. */
  section?: 'book_converter'
  q?: string
  kind?: DocumentKind | 'all'
  file_type?: 'pdf' | 'excel' | 'word' | 'csv' | 'image' | 'text' | 'other' | ''
  tool?: string
  status?: DocumentStatus | ''
  user_id?: string
  from?: string // YYYY-MM-DD (IST calendar date)
  to?: string
  limit?: number
}

const FILE_TYPE_MIMES: Record<string, string[]> = {
  pdf: ['application/pdf'],
  excel: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel'],
  word: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  csv: ['text/csv', 'text/tab-separated-values'],
  image: ['image/jpeg', 'image/png', 'image/webp'],
  text: ['text/plain'],
}

export function documentScope(session: Session): 'organisation' | 'self' | 'blocked' {
  if (can(session, 'tools.documents.read', 'organisation')) return 'organisation'
  if (can(session, 'tools.documents.read', 'self')) return 'self'
  return 'blocked'
}

/** The firm is the tenant (the source project scoped by organisation). */
async function organisationIdOf(session: Session): Promise<string> {
  return session.firmId
}

function scopeWhere(session: Session, organisationId: string): Record<string, unknown> {
  const scope = documentScope(session)
  if (scope === 'blocked') throw ApiError.forbidden()
  return scope === 'organisation'
    ? { organisationId }
    : { organisationId, userId: session.userId }
}

/** Storage key: <firm>/tools/<doc>/<random>-<safe name>. Never derived from client input alone. */
function storageKey(organisationId: string, documentId: string, safeName: string): string {
  return `${organisationId}/tools/${documentId}/${crypto.randomBytes(4).toString('hex')}-${safeName.replace(/[^\w.-]/g, '_').slice(-120)}`
}
const derivedKey = (doc: { organisationId: string; id: string }, name: string) => `${doc.organisationId}/tools/${doc.id}/derived/${name}`

const include = {
  outputJobs: { orderBy: { createdAt: 'desc' as const }, take: 1 },
}

/** A tool_documents row with its creator's label (the source read it through the User relation). */
export interface ToolDocumentRow {
  id: string
  organisationId: string
  firmId: string
  userId: string
  kind: string
  originalFilename: string
  storedFilename: string
  mimeType: string
  fileSize: number
  storagePath: string
  sourceTool: string | null
  parentDocumentId: string | null
  status: string
  errorMessage: string | null
  metaJson: Record<string, unknown> | null
  createdAt: Date
  updatedAt: Date
  deletedAt: Date | null
  outputJobs?: { id: string }[]
  user: { id: string; label: string }
}

/** Attach `user: { id, label }` to each row (one lookup for the whole page). */
async function withUsers(rows: Omit<ToolDocumentRow, 'user'>[]): Promise<ToolDocumentRow[]> {
  const labels = await userLabels([...new Set(rows.map((r) => r.userId))])
  return rows.map((r) => ({ ...r, user: { id: r.userId, label: labels.get(r.userId) ?? 'Former member' } }))
}
const one = async (row: Omit<ToolDocumentRow, 'user'> | null): Promise<ToolDocumentRow | null> => (row ? (await withUsers([row]))[0] : null)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const DocumentService = {
  organisationIdOf,
  documentScope,

  /** Store an uploaded (input) file. */
  async createDocument(input: {
    session: Session
    originalFilename: string
    mimeType: string
    bytes: Buffer
    sourceTool?: string | null
    meta?: Record<string, unknown>
  }): Promise<ToolDocumentRow> {
    const organisationId = await organisationIdOf(input.session)
    const id = crypto.randomUUID()
    const safe = sanitizeFilename(input.originalFilename)
    const key = storageKey(organisationId, id, safe)
    await putObject(key, input.bytes, input.mimeType)
    await prisma.toolDocument.create({
      data: {
        id,
        userId: input.session.userId,
        kind: 'input',
        originalFilename: safe,
        storedFilename: safe,
        mimeType: input.mimeType,
        fileSize: input.bytes.length,
        storagePath: key,
        sourceTool: input.sourceTool ?? null,
        status: 'completed',
        metaJson: input.meta ?? null,
      },
    })
    await prisma.toolDocumentVersion.create({ data: { documentId: id, version: 1, storagePath: key, fileSize: input.bytes.length } })
    return (await one(await prisma.toolDocument.findFirstOrThrow({ where: { id }, include })))!
  },

  /** Persist a tool's output. Always creates a record — success or not. */
  async saveGeneratedDocument(input: {
    session: Pick<Session, 'userId'>
    organisationId: string
    toolId: string
    filename: string
    mimeType: string
    bytes: Buffer
    parentDocumentId?: string | null
    meta?: Record<string, unknown>
  }): Promise<ToolDocumentRow> {
    const id = crypto.randomUUID()
    const safe = sanitizeFilename(input.filename, 'output')
    const key = storageKey(input.organisationId, id, safe)
    await putObject(key, input.bytes, input.mimeType)
    await prisma.toolDocument.create({
      data: {
        id,
        userId: input.session.userId,
        kind: 'output',
        originalFilename: safe,
        storedFilename: safe,
        mimeType: input.mimeType,
        fileSize: input.bytes.length,
        storagePath: key,
        sourceTool: input.toolId,
        parentDocumentId: input.parentDocumentId ?? null,
        status: 'completed',
        metaJson: input.meta ?? null,
      },
    })
    await prisma.toolDocumentVersion.create({ data: { documentId: id, version: 1, storagePath: key, fileSize: input.bytes.length } })
    return (await one(await prisma.toolDocument.findFirstOrThrow({ where: { id }, include })))!
  },

  /** A failed run still leaves a record (§13) — no bytes, a stored reason. */
  async saveFailedDocument(input: {
    session: Pick<Session, 'userId'>
    organisationId: string
    toolId: string
    filename: string
    mimeType: string
    parentDocumentId?: string | null
    errorMessage: string
    meta?: Record<string, unknown>
  }): Promise<ToolDocumentRow> {
    const row = await prisma.toolDocument.create({
      data: {
        userId: input.session.userId,
        kind: 'output',
        originalFilename: sanitizeFilename(input.filename, 'output'),
        storedFilename: '',
        mimeType: input.mimeType,
        fileSize: 0,
        storagePath: '',
        sourceTool: input.toolId,
        parentDocumentId: input.parentDocumentId ?? null,
        status: 'failed',
        errorMessage: input.errorMessage,
        metaJson: input.meta ?? null,
      },
    })
    return (await one(row))!
  },

  async getDocuments(session: Session, f: DocumentFilters): Promise<{ items: ToolDocumentRow[]; scope: 'organisation' | 'self' }> {
    const organisationId = await organisationIdOf(session)
    const where: Record<string, unknown> = { ...alive, ...scopeWhere(session, organisationId) }
    const kind = f.kind ?? 'output'
    if (kind !== 'all') where.kind = kind
    if (f.section === 'book_converter') where.AND = [{ sourceTool: { in: CONVERTER_TOOL_IDS } }]
    else where.AND = [{ OR: [{ sourceTool: null }, { sourceTool: { notIn: CONVERTER_TOOL_IDS } }] }]
    if (f.tool) where.sourceTool = f.tool
    if (f.status) where.status = f.status
    // The "Created by" filter narrows an organisation-wide view; it must
    // never replace the caller's own-documents scope.
    if (f.user_id && documentScope(session) === 'organisation') where.userId = f.user_id
    if (f.file_type) {
      const mimes = FILE_TYPE_MIMES[f.file_type]
      if (mimes) where.mimeType = { in: mimes }
      else if (f.file_type === 'other') where.mimeType = { notIn: Object.values(FILE_TYPE_MIMES).flat() }
    }
    if (f.from || f.to) {
      // Calendar dates are IST; convert the bounds to UTC instants.
      const gte = f.from ? new Date(`${f.from}T00:00:00+05:30`) : undefined
      const lte = f.to ? new Date(`${f.to}T23:59:59.999+05:30`) : undefined
      where.createdAt = { ...(gte ? { gte } : {}), ...(lte ? { lte } : {}) }
    }
    if (f.q) {
      const q = f.q.trim()
      if (q) where.OR = [{ originalFilename: { contains: q, mode: 'insensitive' } }, { sourceTool: { contains: q, mode: 'insensitive' } }, { mimeType: { contains: q, mode: 'insensitive' } }]
    }
    const items = await withUsers(await prisma.toolDocument.findMany({
      where, include, orderBy: { createdAt: 'desc' }, take: Math.min(f.limit ?? 200, 500),
    }))
    return { items, scope: documentScope(session) as 'organisation' | 'self' }
  },

  async getDocument(session: Session, id: string): Promise<ToolDocumentRow> {
    const organisationId = await organisationIdOf(session)
    if (!UUID.test(id)) throw ApiError.notFound('Document not found.')
    const doc = await one(await prisma.toolDocument.findFirst({ where: { id, ...alive, ...scopeWhere(session, organisationId) }, include }))
    if (!doc) throw ApiError.notFound('Document not found.')
    return doc
  },

  /** Owner-only variant used when a job needs the input it was given. */
  async getOwnedDocuments(session: Session, ids: string[]): Promise<ToolDocumentRow[]> {
    const organisationId = await organisationIdOf(session)
    if (!ids.every((i) => UUID.test(i))) throw ApiError.notFound('One of the uploaded files could not be found.')
    const rows = await withUsers(await prisma.toolDocument.findMany({
      where: { id: { in: ids }, ...alive, organisationId, userId: session.userId }, include,
    }))
    // Preserve the caller's order — merge order is the user's order.
    const byId = new Map(rows.map((r) => [r.id, r]))
    const ordered = ids.map((id) => byId.get(id)).filter((r): r is ToolDocumentRow => Boolean(r))
    if (ordered.length !== ids.length) throw ApiError.notFound('One of the uploaded files could not be found.')
    return ordered
  },

  async readBytes(doc: Pick<ToolDocumentRow, 'storagePath' | 'status'>): Promise<Buffer> {
    if (!doc.storagePath) throw ApiError.unprocessable('no_file', 'This document has no file — the conversion failed.')
    return getObject(doc.storagePath)
  },

  /**
   * Where the browser fetches the bytes. The source minted an HMAC-signed URL; here the download route is on the
   * app's own origin and checks the signed-in member and firm like every other route, so the link is plain.
   */
  downloadLink(_session: Session, doc: Pick<ToolDocumentRow, 'id'>, inline = false): SignedLink {
    return { url: `/api/tool-documents/${doc.id}/download${inline ? '?inline=1' : ''}`, expires_at: new Date(Date.now() + 15 * 60_000).toISOString() }
  },

  async deleteDocument(session: Session, id: string): Promise<ToolDocumentRow> {
    const doc = await DocumentService.getDocument(session, id)
    const own = doc.userId === session.userId
    if (!(own ? can(session, 'tools.documents.manage', 'self') : can(session, 'tools.documents.manage', 'organisation'))) {
      throw ApiError.forbidden('You do not have permission to delete this document.')
    }
    await prisma.toolDocument.update({ where: { id: doc.id }, data: { deletedAt: new Date() } })
    // The file, every stored version and any rendered page thumbnails.
    const versions = await prisma.toolDocumentVersion.findMany({ where: { documentId: doc.id } })
    const pages = Math.min(Number((doc.metaJson as { page_count?: unknown } | null)?.page_count) || 0, 120)
    const keys = new Set<string>([doc.storagePath, ...versions.map((v) => v.storagePath as string), ...Array.from({ length: pages }, (_, i) => derivedKey(doc, `thumb-${i + 1}.png`))])
    keys.delete('')
    await deleteObjects([...keys]).catch(() => undefined)
    return doc
  },

  /** Cache a derived artefact (page thumbnail) next to the document. */
  async putDerived(doc: Pick<ToolDocumentRow, 'organisationId' | 'id'>, name: string, bytes: Buffer): Promise<string> {
    const key = derivedKey(doc, name)
    await putObject(key, bytes, name.endsWith('.png') ? 'image/png' : 'application/octet-stream')
    return key
  },
  async getDerived(doc: Pick<ToolDocumentRow, 'organisationId' | 'id'>, name: string): Promise<Buffer | null> {
    const key = derivedKey(doc, name)
    return (await headObject(key)) ? getObject(key) : null
  },
}
