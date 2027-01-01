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
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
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
  'not_entry', // text message with no money in it (normal chat), hidden
  'statement', // routed to the statements inbox
]);
export const captureKind = pgEnum('capture_kind', ['image', 'text', 'document']);
export const entrySource = pgEnum('entry_source', ['screenshot', 'bill', 'text', 'manual', 'statement', 'kanakku']);
export const payMode = pgEnum('pay_mode', ['cash', 'upi', 'card', 'bank_transfer', 'cheque', 'unknown']);
export const accountSource = pgEnum('account_source', ['auto', 'bank_match', 'manual']);
export const bankAccountKind = pgEnum('bank_account_kind', ['bank', 'cash']);
export const proofKind = pgEnum('proof_kind', ['screenshot', 'bill', 'text']);
export const statementSource = pgEnum('statement_source', ['upload', 'whatsapp']);
export const statementFileKind = pgEnum('statement_file_kind', ['csv', 'xlsx', 'pdf_text', 'pdf_scanned', 'image']);
export const statementParseStatus = pgEnum('statement_parse_status', [
  'queued',
  'parsed',
  'needs_mapping',
  'needs_account',
  'needs_password',
  'awaiting_key',
  'extracting',
  'failed',
]);
export const shareMode = pgEnum('share_mode', ['live', 'snapshot']);
export const opsKind = pgEnum('ops_kind', ['backup', 'restore_test', 'health_check']);
export const opsStatus = pgEnum('ops_status', ['running', 'ok', 'warning', 'failed']);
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
  // Better Auth admin plugin: platform role ('admin' = Capnero platform admin) and account bans.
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
  /** Text-message keywords (§5.2), editable per firm; merged with the built-in lists. */
  text_rules?: { inflow: string[]; outflow: string[] };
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
  // 'user' = a User login: a business keeping its own books (one hidden client, simple /my screens); 'firm' = accounting firm.
  kind: text('kind').$type<'firm' | 'user'>().notNull().default('firm'),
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
    /** Client profile: the business's registered name, the person to talk to, and how to reach them. */
    companyName: text('company_name'),
    contactName: text('contact_name'),
    email: text('email'),
    phone: text('phone'),
    /** The client's login for their report link. The password is encrypted with ENCRYPTION_KEY (not hashed): it is emailed with the link. */
    portalUsername: text('portal_username'),
    portalPasswordEnc: text('portal_password_enc'),
    /** Passwords the client gave for its locked files, newest first. Each is AES-256-GCM via encryptSecret (@ledgerlens/server/file-passwords). */
    filePasswordsEnc: jsonb('file_passwords_enc').$type<string[]>().notNull().default([]),
    /** Ledger entries go into this client's Books company on their own (Books company created if missing). */
    booksAutoPost: boolean('books_auto_post').notNull().default(true),
    /** 'regular' | 'composition' | 'unregistered'. null: not said (a GSTIN on record means regular). Not regular: GST on bills is cost. */
    gstRegistration: text('gst_registration'),
    /** false: the business gives no sales invoices, so money received from customers is its income (Sales). null / true: it does. */
    issuesInvoices: boolean('issues_invoices'),
    /** Report link sent to the client's WhatsApp group by itself: 0 = every week, else every 1/2/3/12 months (null: off). */
    linkWaEvery: integer('link_wa_every'),
    /** Weekly: weekday 1 (Mon) – 7 (Sun). Otherwise the day of the month. */
    linkWaDay: integer('link_wa_day'),
    /** Yearly: the month (1–12). */
    linkWaMonth: integer('link_wa_month'),
    /** The day the schedule was set: the first send is on or after it. */
    linkWaFrom: date('link_wa_from'),
    linkWaLastSent: date('link_wa_last_sent'),
    linkWaLastError: text('link_wa_last_error'),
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
    /** Set by a group sync when the linked number is no longer in this group (cleared if it is seen again). */
    leftAt: timestamp('left_at', { withTimezone: true }),
    shortId: char('short_id', { length: 4 }).notNull(),
    ...ts(),
  },
  (t) => [index('client_groups_client_id_fk_idx').on(t.clientId), 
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
    /** Null for files uploaded by hand in the app (no WhatsApp group). */
    clientGroupId: uuid('client_group_id').references(() => clientGroups.id, { onDelete: 'cascade' }),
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
    /**
     * The caption read first, before the attachment (company, purpose, party, amount, reference): stored so a retry or
     * a later step reuses the same reading. Null until read (or for a message without a caption / text).
     */
    captionIntent: jsonb('caption_intent').$type<Record<string, unknown>>(),
    /**
     * Where the caption came from when the file had none of its own: an earlier text message of the same sender that
     * introduces the files after it ({ from }), or several that could be meant ({ ambiguous: [ids] } — held, none chosen).
     */
    captionSource: jsonb('caption_source').$type<{ from?: string; ambiguous?: string[] }>(),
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
    /** Books & Tally: what the WhatsApp message carried. image_key stays null for text. */
    kind: captureKind('kind').notNull().default('image'),
    textBody: text('text_body'),
    documentName: text('document_name'),
    documentMime: text('document_mime'),
    ...ts(),
  },
  (t) => [index('captures_client_id_fk_idx').on(t.clientId), 
    uniqueIndex('captures_msg_group_uq').on(t.waMessageId, t.clientGroupId),
    index('captures_firm_sha_idx').on(t.firmId, t.imageSha256),
    index('captures_firm_status_idx').on(t.firmId, t.status),
    index('captures_firm_created_idx').on(t.firmId, t.createdAt),
    index('captures_firm_client_kind_idx').on(t.firmId, t.clientId, t.kind, t.messageTs),
    check('captures_text_has_body', sql`${t.kind} <> 'text' or ${t.textBody} is not null`),
    check('captures_bytes_nonneg', sql`${t.bytes} is null or ${t.bytes} >= 0`),
  ],
);

/**
 * Where an entry's key values came from: printed on the document, computed from printed figures, read from the bank
 * statement, confirmed by a person — or only inferred (AI guess, the WhatsApp message time). An inferred value is
 * never treated as verified: the entry does not post to Books until a person confirms it.
 */
export type ValueSource = 'printed' | 'computed' | 'statement' | 'person' | 'inferred' | 'message_time';
export type ValueSources = Partial<Record<'amount' | 'date' | 'tax' | 'party' | 'payMode', ValueSource>>;
export const UNVERIFIED_SOURCES: readonly ValueSource[] = ['inferred', 'message_time'];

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
    /** Primary proof. Null only for manual entries; extra proofs live in entry_proofs. */
    captureId: uuid('capture_id')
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
    valueSources: jsonb('value_sources').$type<ValueSources>(),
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
    // Books & Tally (ADR 0006). These rows ARE the book entries.
    source: entrySource('source').notNull().default('screenshot'),
    billNo: text('bill_no'),
    /** A bill: 'sale' (the client sold), 'purchase' (the client bought, named as buyer) or 'expense' (a receipt). */
    billKind: text('bill_kind'),
    /** GST printed on a sale / purchase bill (paise) and the other side's GSTIN. */
    billTax: jsonb('bill_tax').$type<{ partyGstin: string | null; taxablePaise: number | null; cgstPaise: number | null; sgstPaise: number | null; igstPaise: number | null; cessPaise?: number | null; roundOffPaise?: number | null; asset?: boolean; assetName?: string; originalBillNo?: string; reverseCharge?: boolean; itc?: boolean; loan?: LoanSplit; hsn?: { hsn: string; taxablePaise: number }[] }>(),
    /** the client document (invoice, note…) this entry was read from */
    documentId: uuid('document_id'),
    payMode: payMode('pay_mode').notNull().default('unknown'),
    cardLast4: char('card_last4', { length: 4 }),
    accountId: uuid('account_id').references(() => bankAccounts.id, { onDelete: 'set null' }),
    accountSource: accountSource('account_source').notNull().default('auto'),
    partyName: text('party_name'),
    narration: text('narration'),
    /** Bank <-> Cash transfer: both sides share this id (migration 0011). Not the client's money in / out. */
    transferId: uuid('transfer_id'),
    /**
     * The invoice's own identity — kind | party (GSTIN, else name) | bill number | amount | financial year — set by
     * the trigger txn_invoice_key (migration 0034) on every bill with a kind and a number; null for everything else.
     * One live entry per invoice per client (txn_invoice_uq). Not written by the app.
     */
    invoiceKey: text('invoice_key'),
    ...ts(),
  },
  (t) => [index('transactions_client_id_fk_idx').on(t.clientId), index('transactions_account_id_fk_idx').on(t.accountId), index('transactions_client_group_id_fk_idx').on(t.clientGroupId), 
    // A bank line is one payment: one live payment entry per line (an invoice it settles may carry it too). Migration 0034.
    uniqueIndex('txn_bank_line_uq')
      .on(t.firmId, t.bankLineId)
      .where(sql`${t.bankLineId} is not null and ${t.reviewState} not in ('rejected', 'duplicate') and coalesce(${t.billKind}, '') not in ('sale', 'purchase', 'sale_return', 'purchase_return')`),
    uniqueIndex('txn_invoice_uq')
      .on(t.firmId, t.clientId, t.invoiceKey)
      .where(sql`${t.invoiceKey} is not null and ${t.reviewState} not in ('duplicate', 'rejected')`),
    index('txn_transfer_idx')
      .on(t.transferId)
      .where(sql`${t.transferId} is not null`),
    index('txn_firm_client_account_at_idx').on(t.firmId, t.clientId, t.accountId, t.txnAt),
    index('txn_firm_client_amount_idx').on(t.firmId, t.clientId, t.amountPaise),
    check('txn_amount_nonneg', sql`${t.amountPaise} is null or ${t.amountPaise} >= 0`),
    check('txn_card_last4_digits', sql`${t.cardLast4} is null or ${t.cardLast4} ~ '^[0-9]{4}$'`),
    check('txn_capture_unless_manual', sql`${t.captureId} is not null or ${t.documentId} is not null or ${t.source}::text in ('manual', 'statement', 'kanakku')`),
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
  // Books & Tally (ADR 0006)
  bankAccountId: uuid('bank_account_id').references(() => bankAccounts.id, { onDelete: 'set null' }),
  source: statementSource('source').notNull().default('upload'),
  captureId: uuid('capture_id').references(() => captures.id, { onDelete: 'set null' }),
  fileKind: statementFileKind('file_kind'),
  fileName: text('file_name'),
  parseStatus: statementParseStatus('parse_status').notNull().default('parsed'),
  parseError: text('parse_error'),
  openingBalancePaise: paise('opening_balance_paise'),
  closingBalancePaise: paise('closing_balance_paise'),
  modelUsed: text('model_used'),
  uploadedBy: text('uploaded_by'),
  ...ts(),
}, (t) => [index('bank_statements_client_id_fk_idx').on(t.clientId), index('bank_statements_bank_account_id_fk_idx').on(t.bankAccountId), 
  index('stmts_firm_client_account_idx').on(t.firmId, t.clientId, t.bankAccountId, t.periodEnd),
  index('stmts_firm_parse_status_idx').on(t.firmId, t.parseStatus),
  check('stmts_period_order', sql`${t.periodStart} is null or ${t.periodEnd} is null or ${t.periodEnd} >= ${t.periodStart}`),
  check('stmts_row_count_nonneg', sql`${t.rowCount} >= 0`),
]);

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
    // Books & Tally (ADR 0006). Denormalised from the statement (a trigger fills it when omitted).
    bankAccountId: uuid('bank_account_id').references(() => bankAccounts.id, { onDelete: 'cascade' }),
    /** sha256(account|date|amount|narration|balance) — overlapping statements never double-count. */
    lineHash: text('line_hash').notNull(),
    ignoreReason: text('ignore_reason'),
    ...ts(),
  },
  (t) => [index('bank_lines_bank_account_id_fk_idx').on(t.bankAccountId), 
    index('bank_lines_firm_utr_idx').on(t.firmId, t.extractedUtr),
    index('bank_lines_stmt_idx').on(t.statementId),
    uniqueIndex('bank_lines_account_hash_uq').on(t.firmId, t.bankAccountId, t.lineHash),
    index('bank_lines_firm_account_posted_idx').on(t.firmId, t.bankAccountId, t.postedAt),
    index('bank_lines_txn_idx').on(t.transactionId),
    check('bank_lines_amounts_nonneg', sql`${t.debitPaise} >= 0 and ${t.creditPaise} >= 0`),
    check('bank_lines_one_side', sql`not (${t.debitPaise} > 0 and ${t.creditPaise} > 0)`),
  ],
);

export const bankAccounts = pgTable(
  'bank_accounts',
  {
    id: id(),
    firmId: firmId(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    kind: bankAccountKind('kind').notNull().default('bank'),
    bankName: text('bank_name').notNull(),
    accountMasked: text('account_masked'),
    last4: char('last4', { length: 4 }),
    ifsc: text('ifsc'),
    nickname: text('nickname'),
    accountType: text('account_type').$type<'current' | 'savings'>(),
    /** what the client calls it in WhatsApp messages ("shop account"); never used as a ledger name */
    calledAs: text('called_as'),
    openingBalancePaise: paise('opening_balance_paise').notNull().default(0),
    openingDate: date('opening_date'),
    /** the opening came from the client's own WhatsApp message ("SBI balance 45,000"): a statement or cash book replaces it */
    openingFromMessage: boolean('opening_from_message').notNull().default(false),
    pdfPasswordEnc: text('pdf_password_enc'), // AES-256-GCM via encryptSecret
    isDefault: boolean('is_default').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    ...ts(),
  },
  (t) => [index('bank_accounts_client_id_fk_idx').on(t.clientId), 
    index('bank_accounts_firm_client_idx').on(t.firmId, t.clientId),
    // Same last 4 digits can exist at two different banks of one client (e.g. SBI XX1234 and City Union XX1234).
    uniqueIndex('bank_accounts_client_bank_last4_uq')
      .on(t.firmId, t.clientId, sql`lower(${t.bankName})`, t.last4)
      .where(sql`${t.last4} is not null`),
    uniqueIndex('bank_accounts_one_cash_uq')
      .on(t.clientId)
      .where(sql`${t.kind} = 'cash'`),
    check('bank_accounts_last4_digits', sql`${t.last4} is null or ${t.last4} ~ '^[0-9]{4}$'`),
    check('bank_accounts_ifsc_format', sql`${t.ifsc} is null or ${t.ifsc} ~ '^[A-Z]{4}0[A-Z0-9]{6}$'`),
  ],
);

export const entryProofs = pgTable(
  'entry_proofs',
  {
    id: id(),
    firmId: firmId(),
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    captureId: uuid('capture_id')
      .notNull()
      .references(() => captures.id, { onDelete: 'cascade' }),
    kind: proofKind('kind').notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('entry_proofs_txn_capture_uq').on(t.transactionId, t.captureId),
    uniqueIndex('entry_proofs_one_primary_uq')
      .on(t.transactionId)
      .where(sql`${t.isPrimary}`),
    index('entry_proofs_capture_idx').on(t.captureId),
    index('entry_proofs_firm_idx').on(t.firmId),
  ],
);

export interface ReportSnapshotPayload {
  [k: string]: unknown;
}

export const reportSnapshots = pgTable(
  'report_snapshots',
  {
    id: id(),
    firmId: firmId(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    accountIds: uuid('account_ids').array().notNull().default(sql`'{}'::uuid[]`),
    version: integer('version').notNull(),
    payload: jsonb('payload').$type<ReportSnapshotPayload>().notNull(),
    pdfKey: text('pdf_key'),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('report_snapshots_scope_idx').on(t.firmId, t.clientId, t.periodFrom, t.periodTo),
    check('report_snapshots_period_order', sql`${t.periodTo} >= ${t.periodFrom}`),
    check('report_snapshots_version_pos', sql`${t.version} > 0`),
  ],
);

export const shareLinks = pgTable(
  'share_links',
  {
    id: id(),
    firmId: firmId(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    /** "Share with client" links only: the token, encrypted with ENCRYPTION_KEY, so the link can be copied again. */
    tokenEnc: text('token_enc'),
    mode: shareMode('mode').notNull(),
    snapshotId: uuid('snapshot_id').references(() => reportSnapshots.id, { onDelete: 'cascade' }),
    periodFrom: date('period_from'),
    periodTo: date('period_to'),
    periodPreset: text('period_preset'),
    accountIds: uuid('account_ids').array().notNull().default(sql`'{}'::uuid[]`),
    allowPeriodChange: boolean('allow_period_change').notNull().default(false),
    pinHash: text('pin_hash'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    showProofs: boolean('show_proofs').notNull().default(true),
    viewCount: integer('view_count').notNull().default(0),
    lastViewedAt: timestamp('last_viewed_at', { withTimezone: true }),
    pdfKey: text('pdf_key'),
    createdBy: text('created_by'),
    ...ts(),
  },
  (t) => [
    index('share_links_firm_client_idx').on(t.firmId, t.clientId, t.createdAt),
    check('share_links_snapshot_has_id', sql`${t.mode} <> 'snapshot' or ${t.snapshotId} is not null`),
    check('share_links_live_has_scope', sql`${t.mode} <> 'live' or ${t.periodPreset} is not null or (${t.periodFrom} is not null and ${t.periodTo} is not null)`),
    check('share_links_period_order', sql`${t.periodFrom} is null or ${t.periodTo} is null or ${t.periodTo} >= ${t.periodFrom}`),
    check('share_links_view_count_nonneg', sql`${t.viewCount} >= 0`),
  ],
);

/** Platform-level (no firm_id, no RLS): nightly backup, weekly restore test and data health-check runs. */
export const opsRuns = pgTable(
  'ops_runs',
  {
    id: id(),
    kind: opsKind('kind').notNull(),
    status: opsStatus('status').notNull().default('running'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    details: jsonb('details').notNull().default({}),
    error: text('error'),
    triggeredBy: text('triggered_by'),
  },
  (t) => [index('ops_runs_kind_started_idx').on(t.kind, t.startedAt)],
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
    /** The same cost by where the file came from. Cost from before this was kept is in none of the three. */
    costKanakkuMicroUsd: bigint('cost_kanakku_micro_usd', { mode: 'number' }).notNull().default(0),
    costWhatsappMicroUsd: bigint('cost_whatsapp_micro_usd', { mode: 'number' }).notNull().default(0),
    costAppMicroUsd: bigint('cost_app_micro_usd', { mode: 'number' }).notNull().default(0),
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

/** Platform-wide secrets, encrypted (AES-256-GCM). Written only through ll_admin_set_secret. */
export const platformSecrets = pgTable('platform_secrets', {
  /** 'user_ai_key' = the one Anthropic key every User login shares */
  key: text('key').primaryKey(),
  valueEnc: text('value_enc').notNull(),
  hint: text('hint'),
  ...ts(),
});

/** What a connected project offers to read (from its tools list). */
export interface McpTool { name: string; title: string; description: string | null; schema: Record<string, unknown> }

/** Another project a Company login takes data from over MCP (Settings → Connections). The key is stored encrypted. */
export const mcpConnections = pgTable(
  'mcp_connections',
  {
    id: id(),
    firmId: firmId(),
    name: text('name').notNull(),
    url: text('url').notNull(),
    keyEnc: text('key_enc'),
    keyHint: text('key_hint'),
    tools: jsonb('tools').$type<McpTool[]>().notNull().default([]),
    /** tools left out because they may change data in the other project */
    hiddenTools: integer('hidden_tools').notNull().default(0),
    hasFiles: boolean('has_files').notNull().default(false),
    lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true }),
    ...ts(),
  },
  (t) => [index('mcp_connections_firm_idx').on(t.firmId)],
);

/**
 * Each file or row already taken for a client, so "Get data" brings only what is new. Deleting the document frees its
 * items. document_id is empty only while the file is being stored.
 */
export const mcpItems = pgTable(
  'mcp_items',
  {
    id: id(),
    firmId: firmId(),
    connectionId: uuid('connection_id').notNull().references(() => mcpConnections.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id').notNull().references(() => clients.id, { onDelete: 'cascade' }),
    hash: text('hash').notNull(),
    documentId: uuid('document_id').references(() => clientDocuments.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('mcp_items_uq').on(t.connectionId, t.clientId, t.hash),
    index('mcp_items_client_idx').on(t.clientId),
    index('mcp_items_document_idx').on(t.documentId),
    index('mcp_items_firm_idx').on(t.firmId),
  ],
);

/** What Capnero asks the user about one Kanakku record (User login → Questions). `entryIds`: entries of the books it may be. */
export interface KanakkuQuestion {
  kind: 'paid' | 'invoice_amount' | 'same' | 'account' | 'changed' | 'linked_changed' | 'cancel_changed' | 'cancel_linked' | 'locked';
  entryIds?: string[];
}
/** What the user answered, kept so the same thing is not asked again. */
export interface KanakkuAnswers { different?: boolean; replaces?: string; accountId?: string; noLine?: boolean }

/** User login → Settings: the business's Kanakku (CRM), read every 15 minutes. One per business; the key is stored encrypted. */
export const kanakkuConnections = pgTable(
  'kanakku_connections',
  {
    id: id(),
    firmId: firmId(),
    clientId: uuid('client_id').notNull().references(() => clients.id, { onDelete: 'cascade' }),
    businessId: text('business_id').notNull(),
    businessName: text('business_name').notNull(),
    businessGstin: text('business_gstin'),
    keyEnc: text('key_enc'),
    /** active; confirm = the two GSTINs differ, the user has to say it is the right business; reconnect = the key was ended; disconnected */
    status: text('status').$type<'active' | 'confirm' | 'reconnect' | 'disconnected'>().notNull(),
    fromDate: text('from_date').notNull(),
    cursor: text('cursor'),
    whatsappConnected: boolean('whatsapp_connected').notNull().default(false),
    setupDoneAt: timestamp('setup_done_at', { withTimezone: true }),
    lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true }),
    lastError: text('last_error'),
    /** After a failed fetch: not tried again before this. */
    retryAt: timestamp('retry_at', { withTimezone: true }),
    fails: integer('fails').notNull().default(0),
    ...ts(),
  },
  (t) => [uniqueIndex('kanakku_connections_client_uq').on(t.clientId), index('kanakku_connections_firm_idx').on(t.firmId)],
);

/** Each Kanakku record seen, so it is taken once, followed when it changes, and left out once the user removed it. */
export const kanakkuRecords = pgTable(
  'kanakku_records',
  {
    id: id(),
    firmId: firmId(),
    clientId: uuid('client_id').notNull().references(() => clients.id, { onDelete: 'cascade' }),
    businessId: text('business_id').notNull(),
    /** invoice, credit_note, payment, expense, file; invoice_paid = our own question about an invoice marked paid with no payment */
    recordType: text('record_type').notNull(),
    recordId: text('record_id').notNull(),
    hash: text('hash').notNull(),
    transactionId: uuid('transaction_id').references(() => transactions.id, { onDelete: 'set null' }),
    captureId: uuid('capture_id').references(() => captures.id, { onDelete: 'set null' }),
    /** taken = its own entry; linked = the user had sent it already; waiting = a question or a file not fetched yet; failed = see error */
    state: text('state').$type<'taken' | 'linked' | 'waiting' | 'failed' | 'cancelled' | 'removed_by_user'>().notNull(),
    /** the record as last sent */
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    question: jsonb('question').$type<KanakkuQuestion>(),
    answers: jsonb('answers').$type<KanakkuAnswers>().notNull().default({}),
    error: text('error'),
    ...ts(),
  },
  (t) => [
    uniqueIndex('kanakku_records_uq').on(t.clientId, t.businessId, t.recordType, t.recordId),
    index('kanakku_records_firm_idx').on(t.firmId),
    index('kanakku_records_txn_idx').on(t.transactionId),
    index('kanakku_records_capture_idx').on(t.captureId),
  ],
);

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
  'bank_accounts',
  'entry_proofs',
  'report_snapshots',
  'share_links',
  'mcp_connections',
  'mcp_items',
  'kanakku_connections',
  'kanakku_records',
] as const;

// Data entry (double-entry books) — separate file, same schema.
export * from './schema-data-entry';
export * from './schema-work-docs';

/**
 * Client Documents: any file a customer hands over (invoices, registers, statements, returns, ZIP folders…), uploaded in
 * bulk on the client page. The worker sorts each one into a bookkeeping input type; files it cannot read wait in
 * "Can't read" with the reason. Sorting only; entries are made from them by later steps.
 *   status: uploaded → reading → sorted | needs_check | cant_read; checked = a person marked it done by hand
 */
/** A bank line that is a loan movement, split from the lender's papers (Client Documents → loan). */
export interface LoanSplit { lender: string; kind: 'disbursal' | 'emi'; principalPaise: number; interestPaise?: number; feePaise?: number; feeGstPaise?: number; feeGstIgst?: boolean; instalment?: number }

export interface DocumentResult {
  /** Ledger entries made from it (invoices, notes, bills) */
  entries?: number;
  duplicates?: number;
  /** a register / return compared with Books */
  check?: { rows: number; matched: number; missing: { ref: string; party: string; amount: string }[]; extra?: number; note?: string };
  /** opening balances set in Books */
  opening?: { ledgers: number; totalPaise: number; rows?: { ledger: string; paise: number; type: 'dr' | 'cr' }[] };
  /** a trial balance / balance sheet as read: the openings, an earlier year's paper, or a later year end's check */
  balances?: { asOf: string; rows: { ledger: string; group: string | null; paise: number; type: 'dr' | 'cr' }[] };
  /** held with the exact reason in note: nothing was changed until it is corrected */
  held?: boolean;
  /** a payment proof filed against the Ledger entry of that payment */
  proofOf?: string;
  /** why it was not worked out (nothing for this type yet, read failed…) */
  note?: string;
  /** the challans printed on it (tax | date | paise | reference), to know another copy of one */
  challans?: string[];
  /** TDS the challan pays under the rent section, and the month it was deducted in (YYYY-MM) */
  rentTds?: { paise: number; month: string };
  /** waiting for evidence that has not arrived yet (the bank statement for that period): nothing posted meanwhile */
  pending?: boolean;
  /** rows matched to entries already in the Ledger / Books (no new entry made) */
  matched?: number;
  /** what was done with a document that makes no entry */
  filed?: 'reference' | 'reconciled' | 'matched';
  /** the reconciliation, row by row, for registers / returns / statements / outstanding lists */
  recon?: { rows: number; matched: number; missing: string[]; mismatched: string[]; extra?: string[] };
  /** a purchase / sales order as read (kept with the document; Books converts it into invoices — it never posts) */
  order?: {
    form: string; order_no: string; date: string; party: string; party_gstin: string; place_of_supply: string;
    lines: { description: string; hsn: string; qty: string; unit: string; rate: string; discount: string; gst_rate: string; amount: string }[];
    charges: { label: string; amount: string; gst_rate: string }[];
    advance: string; total: string;
  };
  /** a GSTR-2B / 2A row by row, as checked against the Ledger (Books → GST & Tax → GSTR-2B) */
  gst2b?: Gst2bResult;
}

/** month: YYYY-MM ("" when the file's period is not readable). A supplier's credit note has minus amounts. */
export interface Gst2bResult {
  month: string;
  rows: {
    no: string; party: string; gstin: string; date: string | null; note: boolean;
    taxablePaise: number | null; igstPaise: number; cgstPaise: number; sgstPaise: number; totalPaise: number | null;
    /** ITC availability as printed ("" when not printed) */
    itc: 'yes' | 'no' | ''; reverseCharge: boolean;
    /** gstin: the bill is in the Ledger under another supplier GSTIN */
    state: 'agrees' | 'differs' | 'missing' | 'gstin';
    ledgerPaise: number | null;
  }[];
  /** purchase / expense bills in the Ledger, within the rows' dates, that the return does not list */
  extra: string[];
}

/**
 * Every successful paid AI read of a client's file (its sort, its invoices, its facts), by the file's content hash:
 * a retry, a restart, a re-upload under another name or the same file on WhatsApp reuses it — one file, one paid read.
 */
export const documentReads = pgTable(
  'document_reads',
  {
    id: id(),
    firmId: firmId(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    sha256: text('sha256').notNull(),
    /** 'sort' | 'invoices' | 'facts:<kind>' */
    kind: text('kind').notNull(),
    model: text('model'),
    costMicroUsd: integer('cost_micro_usd').notNull().default(0),
    result: jsonb('result').$type<Record<string, unknown>>().notNull(),
    ...ts(),
  },
  (t) => [index('document_reads_client_id_fk_idx').on(t.clientId), uniqueIndex('document_reads_file_kind_uq').on(t.firmId, t.clientId, t.sha256, t.kind)],
);

export const clientDocuments = pgTable(
  'client_documents',
  {
    id: id(),
    firmId: firmId(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    /** a file that came out of an uploaded ZIP points at the ZIP */
    parentId: uuid('parent_id'),
    fileName: text('file_name').notNull(),
    mime: text('mime'),
    bytes: integer('bytes').notNull().default(0),
    fileKey: text('file_key').notNull(),
    sha256: text('sha256'),
    status: text('status').notNull().default('uploaded'),
    docType: text('doc_type'),
    /** 'ai' | 'guess' | 'person' */
    typeSource: text('type_source'),
    confidence: real('confidence'),
    /** why it needs a check / cannot be read, in plain words */
    reason: text('reason'),
    period: text('period'),
    party: text('party'),
    summary: text('summary'),
    modelUsed: text('model_used'),
    uploadedBy: text('uploaded_by'),
    /** sent on WhatsApp: the capture it came from */
    /** What the person uploading said about the file(s) (optional): read first, like a WhatsApp caption. */
    description: text('description'),
    captureId: uuid('capture_id'),
    /** a bank statement: the statement it was filed as */
    statementId: uuid('statement_id'),
    /** what was done with it: entries made, checks run, opening balances set */
    result: jsonb('result').$type<DocumentResult>(),
    ...ts(),
  },
  (t) => [index('client_documents_client_id_fk_idx').on(t.clientId), 
    index('client_docs_firm_client_idx').on(t.firmId, t.clientId, t.createdAt),
    index('client_docs_parent_idx').on(t.parentId),
    // Same-file check on every upload, and the capture / statement a document came from.
    index('client_docs_firm_sha_idx').on(t.firmId, t.sha256),
    index('client_docs_capture_idx').on(t.captureId),
    index('client_docs_statement_idx').on(t.statementId),
    check('client_docs_status', sql`${t.status} in ('uploaded','reading','sorted','needs_check','cant_read','checked')`),
  ],
);

// Tools & Converters (uploads, generated files, tool runs) — separate file, same schema.
export * from './schema-tools';
