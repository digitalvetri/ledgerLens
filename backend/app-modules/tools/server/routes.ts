import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { ApiError, handler, ok } from '../../data-entry/server/lib/http'
import { Router, type Req, type Res, type UploadedFile } from '../../data-entry/server/lib/router'
import { can, requireSession, type Session } from './lib/auth'
import { getTool, TOOLS, TOOL_CATEGORIES, TOOL_GROUPS, type ToolDef } from './registry'
import { extensionOf, sanitizeFilename, sniffMime } from './lib/files'
import { DocumentService } from './services/DocumentService'
import { ToolJobService } from './services/ToolJobService'
import { AuditLogService } from './services/AuditLogService'
import { PDFService } from './services/tools/PDFService'
import { ExcelService } from './services/tools/ExcelService'
import { ImageService } from './services/tools/ImageService'
import { CSVService } from './services/tools/CSVService'
import { enqueue, isImplemented } from './runner'
import { toolDocumentToApi, toolJobToApi } from './serialize'
import { userLabels } from '../../data-entry/server/lib/userLabel'
import { setUploadedFileHeaders } from './lib/fileResponse'
import { fontDir } from './lib/fonts'
import { CONVERTER_TOOL_IDS } from './converterFiles'
import { assertFilesClean } from './lib/virusScan'

/**
 * TOOLS HTTP SURFACE (ported from the source project; one router, paths without the /api prefix).
 *
 *   GET  /api/tools                          registry + what this caller may use
 *   POST /api/tools/uploads?tool_id=…        multipart; validates type, magic bytes, size, count
 *   POST /api/tools/:toolId/jobs             { input_document_ids, options } → 202 job
 *   GET  /api/tool-jobs/:id                  poll
 *   GET  /api/tool-documents                 list (scoped) + filters
 *   GET  /api/tool-documents/:id             detail: source, jobs, audit trail
 *   GET  /api/tool-documents/:id/link        signed download / inline link (audited)
 *   GET  /api/tool-documents/:id/preview     xlsx rows / text / csv detection
 *   GET  /api/tool-documents/:id/pages       page count + thumbnail links (PDF)
 *   DELETE /api/tool-documents/:id
 *   GET  /api/tool-documents/:id/download[?inline=1]
 *   GET  /api/tool-documents/:id/thumbs/:page
 *
 * The source served download / thumbnail bytes on HMAC-signed URLs outside its
 * session middleware. Here they are ordinary same-origin routes: the browser
 * sends the session cookie, and the firm + scope checks run like everywhere else.
 */
export const toolsRouter = new Router()

const HARD_MAX_MB = 50
const MAX_FILES = 40

/** Multipart `files` (replaces multer's upload.array('files', 40)), with the same limits and messages. */
function uploadFiles(req: Req, _res: Res, next: (err?: unknown) => void) {
  (async () => {
    let form: FormData
    try { form = await req.raw.formData() } catch { throw ApiError.badRequest('Upload could not be read.') }
    const parts = form.getAll('files').filter((f): f is File => typeof f !== 'string')
    if (parts.length > MAX_FILES) throw ApiError.unprocessable('too_many', 'Too many files in one upload.')
    const files: UploadedFile[] = []
    for (const f of parts) {
      if (f.size > HARD_MAX_MB * 1024 * 1024) throw ApiError.unprocessable('too_large', `File is larger than the ${HARD_MAX_MB} MB limit.`)
      files.push({ fieldname: 'files', originalname: f.name, mimetype: f.type, size: f.size, buffer: Buffer.from(await f.arrayBuffer()) })
    }
    ;(req as Req & { files?: UploadedFile[] }).files = files
    req.body = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string'))
    await assertFilesClean(files)
  })().then(() => next(), next)
}

function requireTools(session: Session) {
  if (!can(session, 'tools.access', 'self')) throw ApiError.forbidden('You do not have access to Tools.')
}

function requireTool(session: Session, toolId: string): ToolDef {
  requireTools(session)
  const tool = getTool(toolId)
  if (!tool) throw ApiError.notFound('No such tool.')
  if (!can(session, tool.permission, 'self')) throw ApiError.forbidden(`You do not have permission to use ${tool.name}.`)
  return tool
}

// ── Registry ─────────────────────────────────────────────────────────────
toolsRouter.get('/tools', handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  const me = (await userLabels([session.userId])).get(session.userId) ?? ''
  ok(res, {
    me: { id: session.userId, name: me },
    can_see_documents: can(session, 'tools.documents.read', 'self'),
    categories: TOOL_CATEGORIES,
    groups: TOOL_GROUPS,
    tools: TOOLS.map((t) => ({
      id: t.id, status: t.status, beta: t.beta === true, permitted: can(session, t.permission, 'self'), implemented: isImplemented(t.id),
      accepts: t.accepts, extensions: t.extensions, max_file_size_mb: t.maxFileSizeMB, multiple: t.multiple, output_type: t.outputType,
    })),
  })
}))

// ── Upload ───────────────────────────────────────────────────────────────
toolsRouter.post('/tools/uploads', uploadFiles, handler(async (req, res) => {
  const session = requireSession(req)
  const toolId = typeof req.query.tool_id === 'string' ? req.query.tool_id : String(req.body?.tool_id ?? '')
  const tool = requireTool(session, toolId)
  if (tool.status !== 'active') throw ApiError.unprocessable('coming_soon', `${tool.name} is coming soon.`)

  const files = (req as Req & { files?: UploadedFile[] }).files ?? []
  if (files.length === 0) throw ApiError.unprocessable('empty', 'Choose a file to upload.')
  if (!tool.multiple && files.length > 1) throw ApiError.unprocessable('single_only', `${tool.name} takes one file at a time.`)

  const limit = tool.maxFileSizeMB * 1024 * 1024
  const created: ReturnType<typeof toolDocumentToApi>[] = []
  for (const f of files) {
    // Web FormData already decodes the filename as UTF-8 (multer handed over latin1).
    const name = sanitizeFilename(f.originalname)
    if (f.size === 0) throw ApiError.unprocessable('empty', `${name} is empty.`)
    if (f.size > limit) throw ApiError.unprocessable('too_large', `File is larger than the ${tool.maxFileSizeMB} MB limit.`)
    const ext = extensionOf(name)
    const sniffed = await sniffMime(f.buffer, ext)
    const accepted = sniffed !== null && tool.accepts.includes(sniffed) && (tool.extensions.length === 0 || tool.extensions.includes(ext) || sniffed !== 'text/plain')
    if (!accepted) {
      const label = tool.extensions.map((e) => e.toUpperCase()).join(', ')
      throw ApiError.unprocessable('unsupported_type', `This file type isn't supported. Upload a ${label} file.`)
    }
    const meta = await inspect(f.buffer, sniffed, name)
    const doc = await DocumentService.createDocument({ session, originalFilename: name, mimeType: sniffed, bytes: f.buffer, sourceTool: tool.id, meta })
    await AuditLogService.log({ session, action: 'upload', toolId: tool.id, documentId: doc.id, status: 'success', meta: { filename: name, size: f.size, mime: sniffed }, req })
    created.push(toolDocumentToApi(doc))
  }
  ok(res, { items: created, count: created.length }, 201)
}))

/** Cheap facts about an input worth showing before the user clicks Convert. */
async function inspect(bytes: Buffer, mime: string, name: string): Promise<Record<string, unknown>> {
  try {
    if (mime === 'application/pdf') {
      const doc = await PDFService.load(bytes)
      return { page_count: doc.getPageCount(), encrypted: doc.isEncrypted, ...(doc.isEncrypted ? { owner_only: await PDFService.ownerOnly(bytes) } : {}) }
    }
    if (mime.startsWith('image/')) {
      const info = await ImageService.info(bytes)
      return { width: info.width, height: info.height }
    }
    if (mime === 'text/csv' || mime === 'text/tab-separated-values' || mime === 'text/plain') {
      const parsed = CSVService.parse(bytes)
      return {
        encoding: parsed.detection.encoding,
        delimiter: parsed.detection.delimiter === '\t' ? 'tab' : parsed.detection.delimiter,
        has_header: parsed.detection.hasHeader,
        rows: parsed.rows.length,
        columns: parsed.columns.length,
        column_types: parsed.columns,
        column_names: parsed.columnNames,
        sample: parsed.rows.slice(0, 6),
      }
    }
  } catch (err) {
    return { inspect_error: err instanceof Error ? err.message : `Could not inspect ${name}` }
  }
  return {}
}

// ── Jobs ─────────────────────────────────────────────────────────────────
toolsRouter.post('/tools/:toolId/jobs', handler(async (req, res) => {
  const session = requireSession(req)
  const tool = requireTool(session, req.params.toolId)
  if (tool.status !== 'active' || !isImplemented(tool.id)) throw ApiError.unprocessable('coming_soon', `${tool.name} is coming soon.`)
  const b = z.object({
    input_document_ids: z.array(z.string().min(1)).min(1).max(40),
    options: z.record(z.string(), z.unknown()).optional(),
  }).safeParse(req.body ?? {})
  if (!b.success) throw ApiError.badRequest('input_document_ids is required.')
  if (!tool.multiple && b.data.input_document_ids.length > 1) throw ApiError.unprocessable('single_only', `${tool.name} takes one file at a time.`)

  const inputs = await DocumentService.getOwnedDocuments(session, b.data.input_document_ids)
  for (const d of inputs) {
    if (d.kind !== 'input' && d.mimeType !== 'application/pdf') throw ApiError.unprocessable('invalid_input', 'Only uploaded files can be converted.')
    if (!tool.accepts.includes(d.mimeType)) throw ApiError.unprocessable('unsupported_type', `${d.originalFilename} isn't a file ${tool.name} accepts.`)
  }
  const organisationId = await DocumentService.organisationIdOf(session)
  const options = b.data.options ?? {}
  // Never persist a password or a drawn signature bitmap in the job record.
  // The PDF editor's edit list (text typed, images pasted) is summarised.
  const { password: _pw, signature_png: _sig, edits, ...storable } = options
  const editSummary = edits && typeof edits === 'object'
    ? { pages: Array.isArray((edits as { pages?: unknown[] }).pages) ? (edits as { pages: unknown[] }).pages.length : 0,
        objects: Array.isArray((edits as { objects?: unknown[] }).objects) ? (edits as { objects: unknown[] }).objects.length : 0 }
    : undefined
  const job = await ToolJobService.createJob({
    session, organisationId, toolId: tool.id, inputDocumentId: inputs[0]?.id ?? null,
    meta: { options: editSummary ? { ...storable, edits: editSummary } : storable, input_document_ids: inputs.map((d) => d.id) },
  })
  enqueue(session, organisationId, job.id, tool, inputs, options)
  ok(res, toolJobToApi(job), 202)
}))

toolsRouter.get('/tool-jobs/:id', handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  const job = await ToolJobService.getJob(session, req.params.id)
  const output = job.outputDocument ? await DocumentService.getDocument(session, job.outputDocument.id).catch(() => null) : null
  ok(res, { ...toolJobToApi(job), output: output ? toolDocumentToApi(output) : null })
}))

// ── Documents ────────────────────────────────────────────────────────────
/** Keeps the files the Book converter made (CSV / XLSX) in its Documents page. Multipart: files, tool_id. */
toolsRouter.post('/tool-documents', uploadFiles, handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  if (!can(session, 'tools.documents.manage', 'self')) throw ApiError.forbidden('You do not have permission to save documents.')
  const toolId = String(req.body?.tool_id ?? '')
  if (!CONVERTER_TOOL_IDS.includes(toolId)) throw ApiError.badRequest('Unknown converter.')
  const files = (req as Req & { files?: UploadedFile[] }).files ?? []
  if (!files.length) throw ApiError.unprocessable('empty', 'There is no file to save.')
  const checked = files.map((f) => {
    const ext = extensionOf(sanitizeFilename(f.originalname))
    const xlsx = ext === 'xlsx' && f.buffer[0] === 0x50 && f.buffer[1] === 0x4b
    if (!f.size || !(xlsx || (ext === 'csv' && !f.buffer.includes(0)))) throw ApiError.unprocessable('unsupported_type', 'Only the converter\'s CSV and Excel files can be saved here.')
    return { f, mimeType: xlsx ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv' }
  })
  const items: ReturnType<typeof toolDocumentToApi>[] = []
  for (const { f, mimeType } of checked) {
    const doc = await DocumentService.saveGeneratedDocument({ session, organisationId: session.firmId, toolId, filename: f.originalname, mimeType, bytes: f.buffer })
    await AuditLogService.log({ session, action: 'upload', toolId, documentId: doc.id, status: 'success', meta: { filename: doc.originalFilename, size: f.size, mime: mimeType }, req })
    items.push(toolDocumentToApi(doc))
  }
  ok(res, { items, count: items.length }, 201)
}))

toolsRouter.get('/tool-documents', handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  const q = z.object({
    section: z.literal('book_converter').optional(),
    q: z.string().optional(),
    kind: z.enum(['input', 'output', 'all']).optional(),
    file_type: z.enum(['pdf', 'excel', 'word', 'csv', 'image', 'text', 'other', '']).optional(),
    tool: z.string().optional(),
    status: z.enum(['processing', 'completed', 'failed', '']).optional(),
    user_id: z.string().optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    limit: z.coerce.number().int().positive().max(500).optional(),
  }).safeParse(req.query)
  if (!q.success) throw ApiError.badRequest('Invalid filter.')
  const { items, scope } = await DocumentService.getDocuments(session, q.data)
  // Distinct creators in scope, for the "Created by" filter.
  const creators = [...new Map(items.map((d) => [d.user.id, d.user.label])).entries()]
    .map(([id, label]) => ({ id, label }))
  ok(res, { items: items.map(toolDocumentToApi), count: items.length, scope, creators })
}))

toolsRouter.get('/tool-documents/:id', handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  const doc = await DocumentService.getDocument(session, req.params.id)
  const parent = doc.parentDocumentId ? await DocumentService.getDocument(session, doc.parentDocumentId).catch(() => null) : null
  const jobs = await ToolJobService.jobsForDocument(doc.id)
  const trail = await AuditLogService.forDocument([doc.id, ...(parent ? [parent.id] : [])])
  ok(res, {
    document: toolDocumentToApi(doc),
    source: parent ? toolDocumentToApi(parent) : null,
    jobs: jobs.map(toolJobToApi),
    audit: trail,
    can_delete: doc.userId === session.userId ? can(session, 'tools.documents.manage', 'self') : can(session, 'tools.documents.manage', 'organisation'),
  })
}))

toolsRouter.get('/tool-documents/:id/link', handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  const doc = await DocumentService.getDocument(session, req.params.id)
  if (doc.status !== 'completed' || !doc.storagePath) throw ApiError.unprocessable('no_file', 'This document has no file to download.')
  const inline = req.query.inline === '1'
  await AuditLogService.log({ session, action: inline ? 'preview' : 'download', toolId: doc.sourceTool, documentId: doc.id, status: 'success', meta: { filename: doc.originalFilename }, req })
  ok(res, DocumentService.downloadLink(session, doc, inline))
}))

toolsRouter.get('/tool-documents/:id/preview', handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  const doc = await DocumentService.getDocument(session, req.params.id)
  if (doc.status !== 'completed' || !doc.storagePath) throw ApiError.unprocessable('no_file', 'This document has no file to preview.')
  const bytes = await DocumentService.readBytes(doc)
  if (doc.mimeType.includes('spreadsheetml')) {
    const p = await ExcelService.preview(bytes, 200)
    return ok(res, { kind: 'sheets', ...p })
  }
  if (doc.mimeType === 'text/plain') {
    return ok(res, { kind: 'text', text: bytes.subarray(0, 400_000).toString('utf8'), truncated: bytes.length > 400_000 })
  }
  if (doc.mimeType === 'text/csv' || doc.mimeType === 'text/tab-separated-values') {
    const parsed = CSVService.parse(bytes)
    return ok(res, { kind: 'sheets', sheets: [{ name: doc.originalFilename, rows: parsed.rows.slice(0, 200), truncated: parsed.rows.length > 200 }] })
  }
  if (doc.mimeType === 'application/pdf' || doc.mimeType.startsWith('image/')) {
    await AuditLogService.log({ session, action: 'preview', toolId: doc.sourceTool, documentId: doc.id, status: 'success', meta: { filename: doc.originalFilename }, req })
    return ok(res, { kind: doc.mimeType === 'application/pdf' ? 'pdf' : 'image', ...DocumentService.downloadLink(session, doc, true) })
  }
  ok(res, { kind: 'none' })
}))

/** Page count and thumbnail links for a PDF input (Split PDF, e-Sign page picker). */
toolsRouter.get('/tool-documents/:id/pages', handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  const doc = await DocumentService.getDocument(session, req.params.id)
  if (doc.mimeType !== 'application/pdf') throw ApiError.unprocessable('not_pdf', 'Thumbnails are only available for PDFs.')
  const bytes = await DocumentService.readBytes(doc)
  const pdf = await PDFService.load(bytes)
  if (pdf.isEncrypted) return ok(res, { page_count: pdf.getPageCount(), encrypted: true, thumbs: [] })
  const count = pdf.getPageCount()
  const max = Math.min(count, 120)
  const cached = await DocumentService.getDerived(doc, 'thumb-1.png')
  if (!cached) {
    const thumbs = await PDFService.thumbnails(bytes, 220, max)
    await Promise.all(thumbs.map((t, i) => DocumentService.putDerived(doc, `thumb-${i + 1}.png`, t)))
  }
  const links = Array.from({ length: max }, (_, i) => ({ page: i + 1, url: `/api/tool-documents/${doc.id}/thumbs/${i + 1}` }))
  ok(res, { page_count: count, encrypted: false, thumbs: links, truncated: count > max })
}))

toolsRouter.delete('/tool-documents/:id', handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  const doc = await DocumentService.deleteDocument(session, req.params.id)
  await AuditLogService.log({ session, action: 'delete', toolId: doc.sourceTool, documentId: doc.id, status: 'success', meta: { filename: doc.originalFilename }, req })
  res.status(204).end()
}))

// ── Byte routes (same-origin, session + firm checked) ────────────────────
/** The PDF editor's fonts (the files the server embeds), so typed text looks the way it will print. */
const EDITOR_FONTS = new Set([
  'LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-BoldItalic.ttf',
  'Carlito-Regular.ttf', 'Carlito-Bold.ttf', 'Tinos-Regular.ttf', 'Tinos-Bold.ttf', 'Tinos-Italic.ttf', 'Tinos-BoldItalic.ttf',
])
toolsRouter.get('/tools/fonts/:file', handler(async (req, res) => {
  requireTools(requireSession(req))
  const file = req.params.file
  if (!EDITOR_FONTS.has(file)) throw ApiError.notFound('Font not found.')
  const bytes = await fs.readFile(path.join(fontDir(), file))
  res.setHeader('Content-Type', 'font/ttf')
  res.setHeader('Cache-Control', 'private, max-age=86400')
  res.send(bytes)
}))

toolsRouter.get('/tool-documents/:id/download', handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  const doc = await DocumentService.getDocument(session, req.params.id)
  if (doc.status !== 'completed' || !doc.storagePath) throw ApiError.notFound('Document not found.')
  const bytes = await DocumentService.readBytes(doc)
  setUploadedFileHeaders(res, { mime: doc.mimeType, filename: doc.originalFilename, inline: req.query.inline === '1', size: bytes.length })
  res.send(bytes)
}))

toolsRouter.get('/tool-documents/:id/thumbs/:page', handler(async (req, res) => {
  const session = requireSession(req)
  requireTools(session)
  const page = Number(req.params.page)
  if (!Number.isInteger(page) || page < 1 || page > 120) throw ApiError.notFound('Thumbnail not found.')
  const doc = await DocumentService.getDocument(session, req.params.id)
  const png = await DocumentService.getDerived(doc, `thumb-${page}.png`)
  if (!png) throw ApiError.notFound('Thumbnail not found.')
  res.setHeader('Content-Type', 'image/png')
  res.setHeader('Cache-Control', 'private, max-age=300')
  res.send(png)
}))
