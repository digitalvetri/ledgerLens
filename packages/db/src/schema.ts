/**
 * §6 data model. Money is always integer paise (bigint, mode 'number' — paise fit in a JS safe integer).
 * Every business table carries firm_id and has RLS enabled (see sql/rls.sql).
 * Better Auth owns user/session/account/verification/two_factor (no firm_id, no RLS).
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().defaultRandom();
const ts = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
const firmId = () =>
  uuid('firm_id')
    .notNull()
    .references(() => firms.id, { onDelete: 'cascade' });
const paise = (name: string) => bigint(name, { mode: 'number' });

// ---------------------------------------------------------------- enums
export const firmStatus = pgEnum('firm_status', ['active', 'past_due', 'suspended', 'cancelled']);
export const role = pgEnum('member_role', ['owner', 'admin', 'staff', 'viewer']);
export const membershipStatus = pgEnum('membership_status', ['active', 'invited', 'disabled']);
export const waStatus = pgEnum('wa_status', ['pending_qr', 'connected', 'disconnected', 'banned']);
export const captureStatus = pgEnum('capture_status', [
  'received',
  'queued',
  'processing',
  'extracted',
  'not_payment',
  'awaiting_key', // stored, waiting for the firm to add its AI API key
  'failed',
]);
export const provider = pgEnum('upi_provider', ['gpay', 'phonepe', 'paytm', 'bhim', 'bank_app', 'other']);
export const txnStatus = pgEnum('txn_status', ['success', 'failed', 'pending', 'unknown']);
export const direction = pgEnum('txn_direction', ['outflow', 'inflow', 'unknown']);
export const reviewState = pgEnum('review_state', [
  'auto_approved',
  'needs_review',
  'approved',
  'rejected',
  'duplicate',
]);
export const reconState = pgEnum('recon_state', ['unreconciled', 'matched', 'unmatched', 'manually_matched']);
export const matchState = pgEnum('match_state', ['unmatched', 'matched', 'ignored']);
export const exportScope = pgEnum('export_scope', ['group', 'client', 'all_groups']);
export const exportKind = pgEnum('export_kind', ['xlsx', 'csv', 'zip']);
export const exportStatus = pgEnum('export_status', ['queued', 'building', 'ready', 'failed']);
export const frequency = pgEnum('schedule_frequency', ['monthly', 'weekly', 'daily']);

// ---------------------------------------------------------------- Better Auth
export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  phone: text('phone'),
  twoFactorEnabled: boolean('two_factor_enabled').default(false),
  theme: text('theme').notNull().default('system'),
  // Better Auth admin plugin: platform role ('admin' = LedgerLens platform admin) and account bans.
  role: text('role').default('user'),
  banned: boolean('banned').default(false),
  banReason: text('ban_reason'),
  banExpires: timestamp('ban_expires', { withTimezone: true }),
  /** Self-registered accounts start 'pending' until a platform admin approves them. Accounts created by an
   *  organization owner/admin, invited members and platform admins are 'approved'. */
  approvalStatus: text('approval_status').notNull().default('approved'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  activeFirmId: uuid('active_firm_id'),
  impersonatedBy: text('impersonated_by'),
});

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
});

export const twoFactor = pgTable('two_factor', {
  id: text('id').primaryKey(),
  secret: text('secret').notNull(),
  backupCodes: text('backup_codes').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  verified: boolean('verified').default(true),
  failedVerificationCount: integer('failed_verification_count').default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
});

// ---------------------------------------------------------------- tenancy
export interface FirmSettings {
  auto_approve_threshold: number;
  retention_months: number;
  timezone: string;
  react_on_capture: boolean;
  max_amount_paise: number;
  include_group_link_in_exports: boolean;
  enforce_2fa: boolean;
  ask_presets: string[];
}

export const DEFAULT_FIRM_SETTINGS: FirmSettings = {
  auto_approve_threshold: 0.9,
  retention_months: 24,
  timezone: 'Asia/Kolkata',
  react_on_capture: false,
  max_amount_paise: 10_00_000_00,
  include_group_link_in_exports: false,
  enforce_2fa: false,
  ask_presets: [
    'Cropped — please resend the full screenshot.',
    'UTR not visible — please resend showing the UTR / UPI Ref No.',
    'Payment shows pending/failed — please confirm the status.',
    'Duplicate — this payment was already received.',
  ],
};

export const firms = pgTable('firms', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  gstin: text('gstin'),
  status: firmStatus('status').notNull().default('active'),
  settings: jsonb('settings').$type<FirmSettings>().notNull().default(DEFAULT_FIRM_SETTINGS),
  monthlyVolume: text('monthly_volume'),
  // Bring-your-own API keys (one-time licence: each firm pays its providers directly). AES-256-GCM ciphertext.
  anthropicKeyEnc: text('anthropic_key_enc'),
  anthropicKeyHint: text('anthropic_key_hint'), // last 4 chars, for display
  anthropicKeyVerifiedAt: timestamp('anthropic_key_verified_at', { withTimezone: true }),
  resendKeyEnc: text('resend_key_enc'),
  resendKeyHint: text('resend_key_hint'),
  emailFrom: text('email_from'),
  onboardedAt: timestamp('onboarded_at', { withTimezone: true }),
  ...ts(),
});

export const memberships = pgTable(
  'memberships',
  {
    id: id(),
    firmId: firmId(),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    role: role('role').notNull(),
    invitedBy: text('invited_by'),
    inviteEmail: text('invite_email'),
    inviteTokenHash: text('invite_token_hash'),
    inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
    status: membershipStatus('status').notNull().default('active'),
    ...ts(),
  },
  (t) => [
    uniqueIndex('memberships_firm_user_uq').on(t.firmId, t.userId),
    index('memberships_user_idx').on(t.userId),
    uniqueIndex('memberships_invite_token_uq').on(t.inviteTokenHash),
  ],
);

export const waConnections = pgTable('wa_connections', {
  id: id(),
  firmId: firmId(),
  evolutionInstance: text('evolution_instance').notNull().unique(),
  phoneNumber: text('phone_number'),
  ownerJid: text('owner_jid'),
  ownerLid: text('owner_lid'),
  displayName: text('display_name'),
  status: waStatus('status').notNull().default('pending_qr'),
  webhookSecret: text('webhook_secret').notNull(), // AES-256-GCM ciphertext
  lastQr: text('last_qr'),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  disconnectedAt: timestamp('disconnected_at', { withTimezone: true }),
  ...ts(),
});

export const clients = pgTable(
  'clients',
  {
    id: id(),
    firmId: firmId(),
    name: text('name').notNull(),
    code: text('code'),
    gstin: text('gstin'),
    notes: text('notes'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    ...ts(),
  },
  (t) => [index('clients_firm_idx').on(t.firmId)],
);

export const clientGroups = pgTable(
  'client_groups',
  {
    id: id(),
    firmId: firmId(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    waConnectionId: uuid('wa_connection_id')
      .notNull()
      .references(() => waConnections.id, { onDelete: 'cascade' }),
    groupJid: text('group_jid').notNull(),
    groupName: text('group_name').notNull(),
    captureEnabled: boolean('capture_enabled').notNull().default(true),
    joinedAt: timestamp('joined_at', { withTimezone: true }),
    botIsAdmin: boolean('bot_is_admin').notNull().default(false),
    inviteCode: text('invite_code'), // encrypted
    inviteFetchedAt: timestamp('invite_fetched_at', { withTimezone: true }),
    shortId: char('short_id', { length: 4 }).notNull(),
    ...ts(),
  },
  (t) => [
    uniqueIndex('client_groups_conn_jid_uq').on(t.waConnectionId, t.groupJid),
    index('client_groups_firm_jid_idx').on(t.firmId, t.groupJid),
  ],
);

export const captures = pgTable(
  'captures',
  {
    id: id(),
    firmId: firmId(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    clientGroupId: uuid('client_group_id')
      .notNull()
      .references(() => clientGroups.id, { onDelete: 'cascade' }),
    waMessageId: text('wa_message_id').notNull(),
    senderJid: text('sender_jid'),
    senderPhone: text('sender_phone'),
    senderName: text('sender_name'),
    resubmissionOf: uuid('resubmission_of'),
    quotedMessageId: text('quoted_message_id'),
    /** Original Evolution {key, message} — required for media download and quoted "Ask in group" replies (ADR 0002). */
    rawMessage: jsonb('raw_message'),
    messageTs: timestamp('message_ts', { withTimezone: true }).notNull(),
    caption: text('caption'),
    imageKey: text('image_key'),
    originalKey: text('original_key'),
    imageSha256: text('image_sha256'),
    imagePhash: text('image_phash'),
    mime: text('mime'),
    bytes: integer('bytes'),
    status: captureStatus('status').notNull().default('received'),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    imageDeletedAt: timestamp('image_deleted_at', { withTimezone: true }),
    ...ts(),
  },
  (t) => [
    uniqueIndex('captures_msg_group_uq').on(t.waMessageId, t.clientGroupId),
    index('captures_firm_sha_idx').on(t.firmId, t.imageSha256),
    index('captures_firm_status_idx').on(t.firmId, t.status),
    index('captures_firm_created_idx').on(t.firmId, t.createdAt),
  ],
);

export interface FieldConfidence {
  amount?: number;
  utr?: number;
  txn_datetime?: number;
  payer?: number;
  payee?: number;
  txn_status?: number;
}

export const transactions = pgTable(
  'transactions',
  {
    id: id(),
    firmId: firmId(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    clientGroupId: uuid('client_group_id').references(() => clientGroups.id, { onDelete: 'set null' }),
    captureId: uuid('capture_id')
      .notNull()
      .unique()
      .references(() => captures.id, { onDelete: 'cascade' }),
    shortId: char('short_id', { length: 8 }).notNull(),
    amountPaise: paise('amount_paise'),
    currency: text('currency').notNull().default('INR'),
    txnAt: timestamp('txn_at', { withTimezone: true }),
    utr: char('utr', { length: 12 }),
    upiTxnId: text('upi_txn_id'),
    provider: provider('provider').notNull().default('other'),
    txnStatus: txnStatus('txn_status').notNull().default('unknown'),
    payerName: text('payer_name'),
    payerVpa: text('payer_vpa'),
    payerAccountMasked: text('payer_account_masked'),
    payerBank: text('payer_bank'),
    payeeName: text('payee_name'),
    payeeVpa: text('payee_vpa'),
    payeeAccountMasked: text('payee_account_masked'),
    payeeBank: text('payee_bank'),
    remarks: text('remarks'),
    category: text('category'),
    direction: direction('direction').notNull().default('unknown'),
    fieldConfidence: jsonb('field_confidence').$type<FieldConfidence>().notNull().default({}),
    overallConfidence: numeric('overall_confidence', { precision: 4, scale: 3, mode: 'number' }),
    validationFlags: text('validation_flags').array().notNull().default(sql`'{}'::text[]`),
    modelUsed: text('model_used'),
    extractionRaw: jsonb('extraction_raw'),
    reviewState: reviewState('review_state').notNull(),
    duplicateOf: uuid('duplicate_of'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reconState: reconState('recon_state').notNull().default('unreconciled'),
    bankLineId: uuid('bank_line_id'),
    reconNote: text('recon_note'),
    reconConfidence: text('recon_confidence'),
    ...ts(),
  },
  (t) => [
    index('txn_firm_client_at_idx').on(t.firmId, t.clientId, t.txnAt.desc()),
    index('txn_firm_group_at_idx').on(t.firmId, t.clientGroupId, t.txnAt.desc()),
    index('txn_needs_review_idx')
      .on(t.firmId, t.reviewState)
      .where(sql`${t.reviewState} = 'needs_review'`),
    uniqueIndex('txn_firm_utr_uq')
      .on(t.firmId, t.utr)
      .where(sql`${t.utr} is not null and ${t.reviewState} not in ('duplicate', 'rejected')`),
    uniqueIndex('txn_firm_short_uq').on(t.firmId, t.shortId),
  ],
);

export const transactionEdits = pgTable(
  'transaction_edits',
  {
    id: id(),
    firmId: firmId(),
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    userId: text('user_id'),
    field: text('field').notNull(),
    oldValue: text('old_value'),
    newValue: text('new_value'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('txn_edits_txn_idx').on(t.transactionId)],
);

export interface ColumnMap {
  date: string;
  narration: string;
  ref?: string | null;
  debit?: string | null;
  credit?: string | null;
  amount?: string | null; // single signed amount column
  drcr?: string | null; // "Dr"/"Cr" indicator column used with `amount`
  balance?: string | null;
}

export const bankMappings = pgTable('bank_mappings', {
  id: id(),
  firmId: firmId(),
  bankName: text('bank_name').notNull(),
  headerFingerprint: text('header_fingerprint').notNull(),
  columnMap: jsonb('column_map').$type<ColumnMap>().notNull(),
  dateFormat: text('date_format').notNull(),
  headerRow: integer('header_row').notNull().default(1),
  ...ts(),
});

export const bankStatements = pgTable('bank_statements', {
  id: id(),
  firmId: firmId(),
  clientId: uuid('client_id')
    .notNull()
    .references(() => clients.id, { onDelete: 'cascade' }),
  bankName: text('bank_name').notNull(),
  accountMasked: text('account_masked'),
  periodStart: timestamp('period_start', { withTimezone: true }),
  periodEnd: timestamp('period_end', { withTimezone: true }),
  fileKey: text('file_key').notNull(),
  mappingId: uuid('mapping_id').references(() => bankMappings.id),
  rowCount: integer('row_count').notNull().default(0),
  status: text('status').notNull().default('uploaded'),
  ...ts(),
});

export const bankLines = pgTable(
  'bank_lines',
  {
    id: id(),
    firmId: firmId(),
    statementId: uuid('statement_id')
      .notNull()
      .references(() => bankStatements.id, { onDelete: 'cascade' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).notNull(),
    narration: text('narration').notNull(),
    refNo: text('ref_no'),
    extractedUtr: char('extracted_utr', { length: 12 }),
    debitPaise: paise('debit_paise').notNull().default(0),
    creditPaise: paise('credit_paise').notNull().default(0),
    balancePaise: paise('balance_paise'),
    matchState: matchState('match_state').notNull().default('unmatched'),
    transactionId: uuid('transaction_id'),
    ...ts(),
  },
  (t) => [index('bank_lines_firm_utr_idx').on(t.firmId, t.extractedUtr), index('bank_lines_stmt_idx').on(t.statementId)],
);

export const exportSchedules = pgTable('export_schedules', {
  id: id(),
  firmId: firmId(),
  frequency: frequency('frequency').notNull(),
  dayOfMonth: integer('day_of_month'),
  weekday: integer('weekday'),
  scope: exportScope('scope').notNull().default('all_groups'),
  clientGroupIds: uuid('client_group_ids').array(),
  emailTo: text('email_to').array().notNull(),
  active: boolean('active').notNull().default(true),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  createdBy: text('created_by'),
  ...ts(),
});

export const exports = pgTable(
  'exports',
  {
    id: id(),
    firmId: firmId(),
    scope: exportScope('scope').notNull(),
    clientGroupId: uuid('client_group_id').references(() => clientGroups.id, { onDelete: 'set null' }),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    kind: exportKind('kind').notNull(),
    status: exportStatus('status').notNull().default('queued'),
    fileKey: text('file_key'),
    fileName: text('file_name'),
    fileCount: integer('file_count').notNull().default(0),
    progressDone: integer('progress_done').notNull().default(0),
    progressTotal: integer('progress_total').notNull().default(0),
    options: jsonb('options').notNull().default({}),
    error: text('error'),
    requestedBy: text('requested_by'),
    scheduleId: uuid('schedule_id').references(() => exportSchedules.id, { onDelete: 'set null' }),
    ...ts(),
  },
  (t) => [index('exports_firm_created_idx').on(t.firmId, t.createdAt)],
);

export const usageCounters = pgTable(
  'usage_counters',
  {
    firmId: firmId(),
    period: char('period', { length: 7 }).notNull(), // YYYY-MM
    capturesProcessed: integer('captures_processed').notNull().default(0),
    aiCallsHaiku: integer('ai_calls_haiku').notNull().default(0),
    aiCallsSonnet: integer('ai_calls_sonnet').notNull().default(0),
    aiCostMicroUsd: bigint('ai_cost_micro_usd', { mode: 'number' }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.firmId, t.period] })],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    firmId: uuid('firm_id').references(() => firms.id, { onDelete: 'cascade' }),
    actorUserId: text('actor_user_id'),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    meta: jsonb('meta').notNull().default({}),
    ip: text('ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('audit_firm_created_idx').on(t.firmId, t.createdAt), index('audit_entity_idx').on(t.entity, t.entityId)],
);

export const featureFlags = pgTable('feature_flags', {
  key: text('key').primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  description: text('description'),
  ...ts(),
});

export const TENANT_TABLES = [
  'firms',
  'memberships',
  'wa_connections',
  'clients',
  'client_groups',
  'captures',
  'transactions',
  'transaction_edits',
  'bank_mappings',
  'bank_statements',
  'bank_lines',
  'export_schedules',
  'exports',
  'usage_counters',
  'audit_log',
] as const;
