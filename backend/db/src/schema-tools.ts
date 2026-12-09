/**
 * Tools & Converters — one document model for every tool (ported from the source project's ToolDocument /
 * ToolDocumentVersion / ToolJob models). Every row is firm-scoped (firm_id + RLS in sql/rls.sql) instead of
 * organisation-scoped. The tool catalogue itself (categories, groups, tools) lives in code
 * (backend/app-modules/tools/server/registry.ts), so jobs carry the registry tool id as text.
 */
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { firms } from './schema';

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const firmId = () =>
  uuid('firm_id')
    .notNull()
    .references(() => firms.id, { onDelete: 'cascade' });

/** A file the Tools section holds: an upload (`kind = input`) or something a tool generated (`kind = output`). */
export const toolDocuments = pgTable(
  'tool_documents',
  {
    id: id(),
    firmId: firmId(),
    /** The member who uploaded / ran it (Better Auth user id). */
    userId: text('user_id').notNull(),
    /** input | output */
    kind: text('kind').notNull().default('output'),
    originalFilename: text('original_filename').notNull(),
    storedFilename: text('stored_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    fileSize: integer('file_size').notNull(),
    /** Object-storage key (firm-prefixed) — never a client-supplied path. Empty for a failed output. */
    storagePath: text('storage_path').notNull(),
    /** Registry tool id that produced / received this document. */
    sourceTool: text('source_tool'),
    parentDocumentId: uuid('parent_document_id').references((): AnyPgColumn => toolDocuments.id, { onDelete: 'set null' }),
    /** processing | completed | failed */
    status: text('status').notNull().default('completed'),
    errorMessage: text('error_message'),
    /** Free-form facts — page count, table count, OCR confidence, signer info … */
    metaJson: jsonb('meta').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('tool_documents_firm_user_idx').on(t.firmId, t.userId),
    index('tool_documents_source_tool_idx').on(t.sourceTool),
    index('tool_documents_status_idx').on(t.status),
    index('tool_documents_created_idx').on(t.firmId, t.createdAt),
  ],
);

export const toolDocumentVersions = pgTable(
  'tool_document_versions',
  {
    id: id(),
    firmId: firmId(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => toolDocuments.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    storagePath: text('storage_path').notNull(),
    fileSize: integer('file_size').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('tool_document_versions_doc_version_uq').on(t.documentId, t.version)],
);

/** Every tool run — queued, processing, completed or failed — is one row. */
export const toolJobs = pgTable(
  'tool_jobs',
  {
    id: id(),
    firmId: firmId(),
    /** Registry tool id. */
    toolId: text('tool_id').notNull(),
    userId: text('user_id').notNull(),
    inputDocumentId: uuid('input_document_id').references(() => toolDocuments.id, { onDelete: 'set null' }),
    outputDocumentId: uuid('output_document_id').references(() => toolDocuments.id, { onDelete: 'set null' }),
    /** queued | processing | completed | failed */
    status: text('status').notNull().default('queued'),
    /** 0–100, reported by the service where it can be determinate. */
    progress: integer('progress').notNull().default(0),
    errorMessage: text('error_message'),
    /** Tool options + per-run facts (all input ids, page counts, warnings …). Never a password or a signature. */
    metaJson: jsonb('meta').$type<Record<string, unknown>>(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('tool_jobs_firm_user_idx').on(t.firmId, t.userId),
    index('tool_jobs_tool_idx').on(t.toolId),
    index('tool_jobs_status_idx').on(t.status),
    index('tool_jobs_created_idx').on(t.createdAt),
    index('tool_jobs_output_idx').on(t.outputDocumentId),
    index('tool_jobs_input_idx').on(t.inputDocumentId),
  ],
);
