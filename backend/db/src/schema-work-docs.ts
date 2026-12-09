/**
 * Document formats — statutory documents, quotations and engagement letters (+ the service master).
 * Ported from AuditOS Workstation (WorkstationDoc, Quotation*, EngagementLetter, EngagementFeeItem, ServiceMaster*).
 * Same columns, snake_case, firm_id for organisationId. Every table has firm_id + RLS (sql/rls.sql).
 *
 * Parties: AuditOS links a document to a Client or a Lead (and records the preparing Employee). LedgerLens has
 * firm clients only, so client_id references clients; lead_id / prepared_by_id are kept as plain optional text.
 *
 * MONEY: integer PAISE (bigint, mode 'number'). DATES: 'YYYY-MM-DD' strings.
 */
import { bigint, boolean, customType, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { clients, firms } from './schema';

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const deletedAt = () => timestamp('deleted_at', { withTimezone: true });
const firmId = () =>
  uuid('firm_id')
    .notNull()
    .references(() => firms.id, { onDelete: 'cascade' });
const clientId = () => uuid('client_id').references(() => clients.id, { onDelete: 'set null' });
const paise = (name: string) => bigint(name, { mode: 'number' });

/** A statutory / secretarial document (consent letter, board resolution, LLP agreement …). */
export const wdDocs = pgTable(
  'wd_docs',
  {
    id: id(),
    firmId: firmId(),
    /** DOC-YYYY-NNNN, unique per firm. */
    docCode: text('doc_code').notNull(),
    docType: text('doc_type').notNull(),
    title: text('title').notNull(),
    clientId: clientId(),
    leadId: text('lead_id'),
    docDate: text('doc_date').notNull(),
    status: text('status').notNull().default('draft'),
    fieldValues: jsonb('field_values'),
    blockConfig: jsonb('block_config'),
    layoutConfig: jsonb('layout_config'),
    preparedById: text('prepared_by_id'),
    finalisedAt: timestamp('finalised_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('wd_docs_code_uq').on(t.firmId, t.docCode),
    index('wd_docs_type_idx').on(t.firmId, t.docType),
    index('wd_docs_client_idx').on(t.clientId),
    index('wd_docs_created_idx').on(t.firmId, t.createdAt),
  ],
);

export const wdQuotations = pgTable(
  'wd_quotations',
  {
    id: id(),
    firmId: firmId(),
    quotationCode: text('quotation_code').notNull(),
    leadId: text('lead_id'),
    clientId: clientId(),
    subject: text('subject').notNull(),
    quoteDate: text('quote_date').notNull(),
    validUntil: text('valid_until').notNull(),
    status: text('status').notNull().default('draft'),
    placeOfSupply: text('place_of_supply'),
    isInterState: boolean('is_inter_state').notNull().default(false),
    gstApplicable: boolean('gst_applicable').notNull().default(true),
    subtotalPaise: paise('subtotal_paise').notNull().default(0),
    discountPaise: paise('discount_paise').notNull().default(0),
    taxablePaise: paise('taxable_paise').notNull().default(0),
    cgstPaise: paise('cgst_paise').notNull().default(0),
    sgstPaise: paise('sgst_paise').notNull().default(0),
    igstPaise: paise('igst_paise').notNull().default(0),
    totalPaise: paise('total_paise').notNull().default(0),
    notes: text('notes'),
    terms: text('terms'),
    templateId: text('template_id').notNull().default('gst-line-item'),
    introduction: text('introduction'),
    closingText: text('closing_text'),
    preparedByName: text('prepared_by_name'),
    preparedByDesignation: text('prepared_by_designation'),
    layoutConfig: jsonb('layout_config'),
    blockConfig: jsonb('block_config'),
    clientSnapshot: jsonb('client_snapshot'),
    preparedById: text('prepared_by_id'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason'),
    convertedTaskId: text('converted_task_id'),
    convertedAt: timestamp('converted_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('wd_quotations_code_uq').on(t.firmId, t.quotationCode),
    index('wd_quotations_client_idx').on(t.clientId),
    index('wd_quotations_status_idx').on(t.firmId, t.status),
    index('wd_quotations_created_idx').on(t.firmId, t.createdAt),
  ],
);

export const wdQuotationItems = pgTable(
  'wd_quotation_items',
  {
    id: id(),
    firmId: firmId(),
    quotationId: uuid('quotation_id')
      .notNull()
      .references(() => wdQuotations.id, { onDelete: 'cascade' }),
    serviceId: text('service_id'),
    description: text('description').notNull(),
    quantityCenti: integer('quantity_centi').notNull().default(100),
    unitRatePaise: paise('unit_rate_paise').notNull().default(0),
    discountPercent: integer('discount_percent').notNull().default(0),
    gstRatePercent: integer('gst_rate_percent').notNull().default(18),
    frequency: text('frequency'),
    category: text('category'),
    detail: text('detail'),
    sacCode: text('sac_code'),
    amountPaise: paise('amount_paise').notNull().default(0),
    taxPaise: paise('tax_paise').notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('wd_quotation_items_q_idx').on(t.quotationId, t.sortOrder)],
);

export const wdQuotationWorkSections = pgTable(
  'wd_quotation_work_sections',
  {
    id: id(),
    firmId: firmId(),
    quotationId: uuid('quotation_id')
      .notNull()
      .references(() => wdQuotations.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    title: text('title').notNull(),
    description: text('description'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('wd_quotation_work_sections_q_idx').on(t.quotationId, t.sortOrder)],
);

export const wdQuotationWorkItems = pgTable(
  'wd_quotation_work_items',
  {
    id: id(),
    firmId: firmId(),
    sectionId: uuid('section_id')
      .notNull()
      .references(() => wdQuotationWorkSections.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    content: text('content').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('wd_quotation_work_items_s_idx').on(t.sectionId, t.sortOrder)],
);

export const wdQuotationTemplates = pgTable(
  'wd_quotation_templates',
  {
    id: id(),
    firmId: firmId(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    configuration: jsonb('configuration'),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('wd_quotation_templates_slug_uq').on(t.firmId, t.slug)],
);

export const wdEngagementLetters = pgTable(
  'wd_engagement_letters',
  {
    id: id(),
    firmId: firmId(),
    letterCode: text('letter_code').notNull(),
    leadId: text('lead_id'),
    clientId: clientId(),
    subject: text('subject').notNull(),
    letterDate: text('letter_date').notNull(),
    effectiveFrom: text('effective_from'),
    effectiveUntil: text('effective_until'),
    financialYear: text('financial_year'),
    status: text('status').notNull().default('draft'),
    recipientSnapshot: jsonb('recipient_snapshot'),
    templateId: text('template_id').notNull().default('standard'),
    blockConfig: jsonb('block_config'),
    layoutConfig: jsonb('layout_config'),
    signatoryName: text('signatory_name'),
    signatoryDesignation: text('signatory_designation'),
    clientSignatoryName: text('client_signatory_name'),
    clientSignatoryDesignation: text('client_signatory_designation'),
    preparedById: text('prepared_by_id'),
    serviceScopes: jsonb('service_scopes'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex('wd_engagement_letters_code_uq').on(t.firmId, t.letterCode),
    index('wd_engagement_letters_client_idx').on(t.clientId),
    index('wd_engagement_letters_created_idx').on(t.firmId, t.createdAt),
  ],
);

export const wdEngagementFeeItems = pgTable(
  'wd_engagement_fee_items',
  {
    id: id(),
    firmId: firmId(),
    letterId: uuid('letter_id')
      .notNull()
      .references(() => wdEngagementLetters.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    service: text('service').notNull(),
    description: text('description'),
    frequency: text('frequency'),
    amountPaise: paise('amount_paise').notNull().default(0),
    billingBasis: text('billing_basis'),
    notes: text('notes'),
  },
  (t) => [index('wd_engagement_fee_items_l_idx').on(t.letterId, t.sortOrder)],
);

export const wdServiceMasters = pgTable(
  'wd_service_masters',
  {
    id: id(),
    firmId: firmId(),
    code: text('code').notNull(),
    category: text('category').notNull(),
    name: text('name').notNull(),
    billingFrequency: text('billing_frequency').notNull().default('Monthly'),
    serviceCode: text('service_code'),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('wd_service_masters_code_uq').on(t.firmId, t.code), index('wd_service_masters_sort_idx').on(t.firmId, t.sortOrder)],
);

export const wdServiceMasterItems = pgTable(
  'wd_service_master_items',
  {
    id: id(),
    firmId: firmId(),
    masterId: uuid('master_id')
      .notNull()
      .references(() => wdServiceMasters.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    content: text('content').notNull(),
    defaultSelected: boolean('default_selected').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('wd_service_master_items_m_idx').on(t.masterId, t.sortOrder)],
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const line = (name: string) => text(name).notNull().default('');

/**
 * The firm's letterhead — one row per firm, printed at the top of every quotation, engagement letter and statutory
 * document whose "Letterhead" switch is on. Created on first read as a demo (the firm's name and GSTIN, placeholder
 * contact lines). The logo is stored inline (PNG/JPEG, at most 500 KB).
 */
export const wdLetterheads = pgTable(
  'wd_letterheads',
  {
    id: id(),
    firmId: firmId(),
    firmName: text('firm_name').notNull(),
    tagline: line('tagline'),
    addressLine1: line('address_line1'),
    addressLine2: line('address_line2'),
    city: line('city'),
    state: line('state'),
    pin: line('pin'),
    phone: line('phone'),
    email: line('email'),
    website: line('website'),
    gstin: line('gstin'),
    pan: line('pan'),
    logo: bytea('logo'),
    logoMime: text('logo_mime'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    updatedBy: text('updated_by'),
  },
  (t) => [uniqueIndex('wd_letterheads_firm_uq').on(t.firmId)],
);
