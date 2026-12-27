/**
 * Data entry — double-entry books per client company. Ported from AuditOS "Data entry" (Bookkeeping*) models,
 * including Inventory and Payroll. Same columns, snake_case, company_id for
 * tallyCompanyId and firm_id for organisationId. Every table has firm_id + RLS (sql/rls.sql).
 *
 * MONEY: integer PAISE (bigint, mode 'number'). DATES: IST-stable 'YYYY-MM-DD' strings.
 * THE ONE WRITER of financial state is de_vouchers + de_voucher_entries, written only through the posting engine.
 */
import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { clients, firms, transactions } from './schema';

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
const companyId = () =>
  uuid('company_id')
    .notNull()
    .references(() => deCompanies.id, { onDelete: 'cascade' });
const paise = (name: string) => bigint(name, { mode: 'number' });

/** One set of books — one per client whose books the firm keeps (a company with no client is firm-level). */
export const deCompanies = pgTable(
  'de_companies',
  {
    id: id(),
    firmId: firmId(),
    name: text('name').notNull(),
    mailingName: text('mailing_name'),
    address: text('address'),
    country: text('country').notNull().default('India'),
    state: text('state'),
    pin: text('pin'),
    phone: text('phone'),
    email: text('email'),
    website: text('website'),
    baseCurrency: text('base_currency').notNull().default('INR'),
    /** Export sales zero-rated under a Letter of Undertaking — output GST legitimately absent. */
    exportUnderLut: boolean('export_under_lut').notNull().default(false),
    /** regular | composition | unregistered | sez | overseas */
    gstRegistrationType: text('gst_registration_type').notNull().default('regular'),
    gstin: text('gstin'),
    pan: text('pan'),
    tan: text('tan'),
    /** Month the financial year begins (Indian FY = 4 / April). */
    fyBeginMonth: integer('fy_begin_month').notNull().default(4),
    /** Calendar date books opened (YYYY-MM-DD, IST-stable). */
    booksBeginFrom: text('books_begin_from').notNull(),
    active: boolean('active').notNull().default(true),
    /** Which section the books belong to: 'data_entry' (old Data entry) or 'auditos' (AuditOS Books). Kept apart. */
    space: text('space').notNull().default('data_entry'),
    /** The client whose books these are. */
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index('de_companies_client_id_fk_idx').on(t.clientId), uniqueIndex('de_companies_firm_name_uq').on(t.firmId, t.space, t.name), index('de_companies_firm_idx').on(t.firmId)],
);

/** Saved column mapping for a client's flat register (one per company + target). */
export const deImportMappings = pgTable(
  'de_import_mappings',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    sheetName: text('sheet_name').notNull(),
    /** sales_register | purchase_register | receipt_register | payment_register */
    target: text('target').notNull(),
    headerRow: integer('header_row').notNull().default(1),
    columnMapJson: jsonb('column_map_json').notNull(),
    dateFormat: text('date_format').notNull().default('DD/MM/YYYY'),
    currencyAliasesJson: jsonb('currency_aliases_json').notNull(),
    version: integer('version').notNull().default(1),
    createdByUserId: text('created_by_user_id'),
    updatedByUserId: text('updated_by_user_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** deleted by a person; the import runs made with it still point here */
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_import_mappings_company_target_uq').on(t.tallyCompanyId, t.target), index('de_import_mappings_company_idx').on(t.tallyCompanyId)],
);

/** One row per import commit — what was actually run. */
export const deImportRuns = pgTable(
  'de_import_runs',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    target: text('target').notNull(),
    fileName: text('file_name').notNull(),
    fileSha256: text('file_sha256').notNull(),
    mappingId: uuid('mapping_id')
      .notNull()
      .references(() => deImportMappings.id),
    mappingVersion: integer('mapping_version').notNull(),
    rowsScanned: integer('rows_scanned').notNull(),
    rowsDerived: integer('rows_derived').notNull(),
    vouchersCreated: integer('vouchers_created').notNull().default(0),
    vouchersSkipped: integer('vouchers_skipped').notNull().default(0),
    vouchersUpdated: integer('vouchers_updated').notNull().default(0),
    ledgersCreated: integer('ledgers_created').notNull().default(0),
    totalPaise: paise('total_paise').notNull().default(0),
    currenciesJson: jsonb('currencies_json').notNull(),
    summaryJson: jsonb('summary_json').notNull(),
    createdByUserId: text('created_by_user_id'),
    createdAt: createdAt(),
  },
  (t) => [index('de_import_runs_company_created_idx').on(t.tallyCompanyId, t.createdAt), index('de_import_runs_mapping_idx').on(t.mappingId)],
);

/** One row per generated client dashboard file. */
export const deClientReports = pgTable(
  'de_client_reports',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    from: text('from').notNull(),
    to: text('to').notNull(),
    periodLabel: text('period_label').notNull(),
    sectionsJson: jsonb('sections_json').notNull(),
    /** Object-storage key of the generated HTML file. */
    storagePath: text('storage_path').notNull(),
    fileName: text('file_name').notNull(),
    fileSha256: text('file_sha256').notNull(),
    sentTo: text('sent_to'),
    createdByUserId: text('created_by_user_id'),
    createdAt: createdAt(),
  },
  (t) => [index('de_client_reports_company_created_idx').on(t.tallyCompanyId, t.createdAt)],
);

/** Financial year; posting into a closed FY is rejected. */
export const deFinancialYears = pgTable(
  'de_financial_years',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    label: text('label').notNull(),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    closed: boolean('closed').notNull().default(false),
    /** Last voucher number used in this year, per voucher type id (numbering restarts every financial year). */
    voucherCounters: jsonb('voucher_counters').$type<Record<string, number>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('de_financial_years_company_label_uq').on(t.tallyCompanyId, t.label), index('de_financial_years_company_idx').on(t.tallyCompanyId)],
);

/** Group of ledgers — the account tree. Primary groups are seeded and cannot be deleted. */
export const deGroups = pgTable(
  'de_groups',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    name: text('name').notNull(),
    parentGroupId: uuid('parent_group_id'),
    /** assets | liabilities | income | expenses */
    nature: text('nature').notNull(),
    affectsPL: boolean('affects_pl').notNull().default(false),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_groups_company_name_uq').on(t.tallyCompanyId, t.name), index('de_groups_company_idx').on(t.tallyCompanyId), index('de_groups_parent_idx').on(t.parentGroupId)],
);

/** A ledger — the leaves of the account tree. */
export const deLedgers = pgTable(
  'de_ledgers',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    name: text('name').notNull(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => deGroups.id),
    openingBalancePaise: paise('opening_balance_paise').notNull().default(0),
    /** dr | cr */
    openingBalanceType: text('opening_balance_type').notNull().default('dr'),
    openingBalanceAsOfFyId: uuid('opening_balance_as_of_fy_id').references(() => deFinancialYears.id),
    address: text('address'),
    contact: text('contact'),
    gstin: text('gstin'),
    pan: text('pan'),
    state: text('state'),
    gstRegistrationType: text('gst_registration_type'),
    creditPeriodDays: integer('credit_period_days'),
    bankAccountName: text('bank_account_name'),
    bankAccountNumber: text('bank_account_number'),
    bankIfsc: text('bank_ifsc'),
    /** JSON blob for default tax config (rate, HSN, gst_component …). */
    taxConfigJson: text('tax_config_json'),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index('de_ledgers_opening_balance_as_of_fy_id_fk_idx').on(t.openingBalanceAsOfFyId), uniqueIndex('de_ledgers_company_name_uq').on(t.tallyCompanyId, t.name), index('de_ledgers_company_idx').on(t.tallyCompanyId), index('de_ledgers_group_idx').on(t.groupId)],
);

/** Voucher type with its own numbering counter. */
export const deVoucherTypes = pgTable(
  'de_voucher_types',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    name: text('name').notNull(),
    code: text('code').notNull(),
    /** auto | manual */
    numberingMethod: text('numbering_method').notNull().default('auto'),
    prefix: text('prefix'),
    suffix: text('suffix'),
    startNumber: integer('start_number').notNull().default(1),
    currentNumber: integer('current_number').notNull().default(0),
    affectsAccounts: boolean('affects_accounts').notNull().default(true),
    affectsStock: boolean('affects_stock').notNull().default(false),
    isOrder: boolean('is_order').notNull().default(false),
    isDefault: boolean('is_default').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_voucher_types_company_name_uq').on(t.tallyCompanyId, t.name), index('de_voucher_types_company_code_idx').on(t.tallyCompanyId, t.code)],
);

/** Voucher header. Accounting lines hang off de_voucher_entries. */
export const deVouchers = pgTable(
  'de_vouchers',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    financialYearId: uuid('financial_year_id')
      .notNull()
      .references(() => deFinancialYears.id),
    voucherTypeId: uuid('voucher_type_id')
      .notNull()
      .references(() => deVoucherTypes.id),
    voucherTypeCode: text('voucher_type_code').notNull(),
    voucherNumber: text('voucher_number').notNull(),
    date: text('date').notNull(),
    referenceNumber: text('reference_number'),
    referenceDate: text('reference_date'),
    narration: text('narration'),
    partyLedgerId: uuid('party_ledger_id').references(() => deLedgers.id),
    placeOfSupply: text('place_of_supply'),
    /** active | cancelled */
    status: text('status').notNull().default('active'),
    totalDebitPaise: paise('total_debit_paise').notNull().default(0),
    totalCreditPaise: paise('total_credit_paise').notNull().default(0),
    taxableValuePaise: paise('taxable_value_paise').notNull().default(0),
    cgstPaise: paise('cgst_paise').notNull().default(0),
    sgstPaise: paise('sgst_paise').notNull().default(0),
    igstPaise: paise('igst_paise').notNull().default(0),
    cessPaise: paise('cess_paise').notNull().default(0),
    roundOffPaise: paise('round_off_paise').notNull().default(0),
    grandTotalPaise: paise('grand_total_paise').notNull().default(0),
    dueDate: text('due_date'),
    currency: text('currency').notNull().default('INR'),
    exchangeRate: numeric('exchange_rate', { precision: 18, scale: 8 }),
    version: integer('version').notNull().default(1),
    createdByUserId: text('created_by_user_id'),
    modifiedByUserId: text('modified_by_user_id'),
    cancelledByUserId: text('cancelled_by_user_id'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index('de_vouchers_party_ledger_id_fk_idx').on(t.partyLedgerId), index('de_vouchers_voucher_type_id_fk_idx').on(t.voucherTypeId), 
    // A voucher number is unique within its type and financial year (numbering restarts each year, as in Tally).
    uniqueIndex('de_vouchers_company_type_fy_number_uq').on(t.tallyCompanyId, t.voucherTypeId, t.financialYearId, t.voucherNumber),
    index('de_vouchers_company_date_idx').on(t.tallyCompanyId, t.date),
    index('de_vouchers_company_type_date_idx').on(t.tallyCompanyId, t.voucherTypeCode, t.date),
    index('de_vouchers_company_party_idx').on(t.tallyCompanyId, t.partyLedgerId),
    index('de_vouchers_fy_idx').on(t.financialYearId),
  ],
);

/** Bank statement line imported on the Banking page. */
export const deBankStatementLines = pgTable(
  'de_bank_statement_lines',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    bankLedgerId: uuid('bank_ledger_id')
      .notNull()
      .references(() => deLedgers.id),
    date: text('date').notNull(),
    description: text('description').notNull(),
    refNumber: text('ref_number'),
    debitPaise: paise('debit_paise').notNull().default(0),
    creditPaise: paise('credit_paise').notNull().default(0),
    balancePaise: paise('balance_paise'),
    importBatch: text('import_batch'),
    status: text('status').notNull().default('unmatched'),
    matchedAt: timestamp('matched_at', { withTimezone: true }),
    matchedByUserId: text('matched_by_user_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index('de_bank_statement_lines_bank_ledger_id_fk_idx').on(t.bankLedgerId), 
    index('de_bank_statement_lines_company_ledger_date_idx').on(t.tallyCompanyId, t.bankLedgerId, t.date),
    // A bank line fed from the Ledger ('bl:<bank_line id>') is one statement line per company, even when two syncs race.
    uniqueIndex('de_bank_statement_lines_company_batch_uq')
      .on(t.tallyCompanyId, t.importBatch)
      .where(sql`${t.importBatch} like 'bl:%' and ${t.deletedAt} is null`),
  ],
);

/** One debit or credit line of a voucher — the sole source of every ledger balance. */
export const deVoucherEntries = pgTable(
  'de_voucher_entries',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    voucherId: uuid('voucher_id')
      .notNull()
      .references(() => deVouchers.id, { onDelete: 'cascade' }),
    ledgerId: uuid('ledger_id')
      .notNull()
      .references(() => deLedgers.id),
    /** dr | cr */
    entryType: text('entry_type').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    currency: text('currency').notNull().default('INR'),
    foreignAmountMinor: paise('foreign_amount_minor'),
    exchangeRate: numeric('exchange_rate', { precision: 18, scale: 8 }),
    narration: text('narration'),
    position: integer('position').notNull().default(0),
    isPartyLedger: boolean('is_party_ledger').notNull().default(false),
    costCentre: text('cost_centre'),
    bankDate: text('bank_date'),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    reconciledByUserId: text('reconciled_by_user_id'),
    bankStatementLineId: uuid('bank_statement_line_id')
      .unique('de_voucher_entries_statement_line_uq')
      .references(() => deBankStatementLines.id),
    createdAt: createdAt(),
  },
  (t) => [index('de_voucher_entries_company_ledger_idx').on(t.tallyCompanyId, t.ledgerId), index('de_voucher_entries_voucher_idx').on(t.voucherId), index('de_voucher_entries_ledger_idx').on(t.ledgerId)],
);

/** Bill-wise allocation — what an invoice creates and what a payment settles. */
export const deBillAllocations = pgTable(
  'de_bill_allocations',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    voucherId: uuid('voucher_id')
      .notNull()
      .references(() => deVouchers.id, { onDelete: 'cascade' }),
    voucherEntryId: uuid('voucher_entry_id')
      .notNull()
      .references(() => deVoucherEntries.id, { onDelete: 'cascade' }),
    ledgerId: uuid('ledger_id')
      .notNull()
      .references(() => deLedgers.id),
    billRef: text('bill_ref').notNull(),
    /** new | against | advance | on_account */
    method: text('method').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    dueDate: text('due_date'),
    date: text('date').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('de_bill_allocations_voucher_entry_id_fk_idx').on(t.voucherEntryId), index('de_bill_allocations_ledger_id_fk_idx').on(t.ledgerId), index('de_bill_allocations_company_ledger_ref_idx').on(t.tallyCompanyId, t.ledgerId, t.billRef), index('de_bill_allocations_voucher_idx').on(t.voucherId)],
);

/**
 * A party's pending bill at the day the books begin (bill-wise opening balance): the bills behind a debtor / creditor
 * ledger's opening, as the opening list prints them. Settled later by 'against' allocations on the same reference.
 */
export const deOpeningBills = pgTable(
  'de_opening_bills',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    ledgerId: uuid('ledger_id')
      .notNull()
      .references(() => deLedgers.id, { onDelete: 'cascade' }),
    billRef: text('bill_ref').notNull(),
    /** the bill's own date as printed; null when the list does not print it (never invented) */
    billDate: text('bill_date'),
    dueDate: text('due_date'),
    /** the day the opening balances are as on (the day before the books begin) */
    asOf: text('as_of').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    /** dr | cr: a bill owed to the client is dr; an advance / bill owed by the client is cr */
    type: text('type').notNull(),
    /** the client document the list was read from */
    sourceDocumentId: uuid('source_document_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('de_opening_bills_company_ledger_ref_uq').on(t.tallyCompanyId, t.ledgerId, t.billRef), index('de_opening_bills_company_idx').on(t.tallyCompanyId)],
);

/** Append-only history of every alteration to a voucher. */
export const deVoucherRevisions = pgTable(
  'de_voucher_revisions',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    voucherId: uuid('voucher_id')
      .notNull()
      .references(() => deVouchers.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    /** created | updated | cancelled | restored | deleted */
    action: text('action').notNull(),
    beforeJson: text('before_json'),
    afterJson: text('after_json'),
    actorUserId: text('actor_user_id'),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [index('de_voucher_revisions_company_created_idx').on(t.tallyCompanyId, t.createdAt), index('de_voucher_revisions_voucher_idx').on(t.voucherId)],
);

export const deBankReconciliations = pgTable(
  'de_bank_reconciliations',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    bankLedgerId: uuid('bank_ledger_id')
      .notNull()
      .references(() => deLedgers.id),
    statementDate: text('statement_date').notNull(),
    bookBalancePaise: paise('book_balance_paise').notNull(),
    statementBalancePaise: paise('statement_balance_paise').notNull(),
    differencePaise: paise('difference_paise').notNull(),
    matchedCount: integer('matched_count').notNull().default(0),
    unmatchedCount: integer('unmatched_count').notNull().default(0),
    notes: text('notes'),
    reconciledByUserId: text('reconciled_by_user_id'),
    createdAt: createdAt(),
  },
  (t) => [index('de_bank_reconciliations_company_ledger_date_idx').on(t.tallyCompanyId, t.bankLedgerId, t.statementDate)],
);

export const deBankCategorizeRules = pgTable(
  'de_bank_categorize_rules',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    matchPattern: text('match_pattern').notNull(),
    counterLedgerId: uuid('counter_ledger_id')
      .notNull()
      .references(() => deLedgers.id),
    direction: text('direction').notNull().default('auto'),
    priority: integer('priority').notNull().default(100),
    source: text('source').notNull().default('user'),
    enabled: boolean('enabled').notNull().default(true),
    label: text('label'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index('de_bank_categorize_rules_company_enabled_priority_idx').on(t.tallyCompanyId, t.enabled, t.priority)],
);

export const deTaxRates = pgTable(
  'de_tax_rates',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    taxType: text('tax_type').notNull(),
    name: text('name').notNull(),
    hsnCode: text('hsn_code'),
    sacCode: text('sac_code'),
    section: text('section'),
    rateBp: integer('rate_bp').notNull().default(0),
    cessBp: integer('cess_bp').notNull().default(0),
    thresholdPaise: paise('threshold_paise'),
    effectiveFrom: text('effective_from'),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_tax_rates_company_type_name_uq').on(t.tallyCompanyId, t.taxType, t.name), index('de_tax_rates_company_type_idx').on(t.tallyCompanyId, t.taxType)],
);

export const deSettings = pgTable(
  'de_settings',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    key: text('key').notNull(),
    valueJson: text('value_json').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('de_settings_company_key_uq').on(t.tallyCompanyId, t.key)],
);

export const deBackups = pgTable(
  'de_backups',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    label: text('label').notNull(),
    payloadJson: text('payload_json').notNull(),
    sizeBytes: integer('size_bytes').notNull().default(0),
    voucherCount: integer('voucher_count').notNull().default(0),
    ledgerCount: integer('ledger_count').notNull().default(0),
    createdByUserId: text('created_by_user_id'),
    createdAt: createdAt(),
  },
  (t) => [index('de_backups_company_created_idx').on(t.tallyCompanyId, t.createdAt)],
);

// ── Inventory masters (AuditOS BookkeepingStock*/Unit/Godown) ──────────────────────────────────────────

export const deStockGroups = pgTable(
  'de_stock_groups',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    name: text('name').notNull(),
    parentId: uuid('parent_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_stock_groups_company_name_uq').on(t.tallyCompanyId, t.name), index('de_stock_groups_company_idx').on(t.tallyCompanyId)],
);

export const deStockCategories = pgTable(
  'de_stock_categories',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    name: text('name').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_stock_categories_company_name_uq').on(t.tallyCompanyId, t.name)],
);

export const deUnits = pgTable(
  'de_units',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    name: text('name').notNull(),
    /** Decimal places allowed when entering a quantity in this unit. */
    decimals: integer('decimals').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_units_company_name_uq').on(t.tallyCompanyId, t.name)],
);

export const deGodowns = pgTable(
  'de_godowns',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    name: text('name').notNull(),
    address: text('address'),
    parentId: uuid('parent_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_godowns_company_name_uq').on(t.tallyCompanyId, t.name)],
);

export const deStockItems = pgTable(
  'de_stock_items',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    name: text('name').notNull(),
    stockGroupId: uuid('stock_group_id').references(() => deStockGroups.id),
    categoryId: uuid('category_id').references(() => deStockCategories.id),
    unitId: uuid('unit_id').references(() => deUnits.id),
    hsnCode: text('hsn_code'),
    /** GST rate in basis points (1800 = 18%). */
    gstRateBp: integer('gst_rate_bp').notNull().default(0),
    /** Reorder level in milli-units. */
    reorderLevelMilli: integer('reorder_level_milli').notNull().default(0),
    standardCostPaise: paise('standard_cost_paise').notNull().default(0),
    standardPricePaise: paise('standard_price_paise').notNull().default(0),
    /** fifo | avg — valuation method for closing stock. */
    valuationMethod: text('valuation_method').notNull().default('avg'),
    batchTracking: boolean('batch_tracking').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_stock_items_company_name_uq').on(t.tallyCompanyId, t.name), index('de_stock_items_company_idx').on(t.tallyCompanyId)],
);

export const deStockBatches = pgTable(
  'de_stock_batches',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    stockItemId: uuid('stock_item_id')
      .notNull()
      .references(() => deStockItems.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    mfgDate: text('mfg_date'),
    expiryDate: text('expiry_date'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('de_stock_batches_item_name_uq').on(t.stockItemId, t.name), index('de_stock_batches_company_idx').on(t.tallyCompanyId)],
);

/** Opening stock per item (optionally per godown / batch); closing stock is always opening + movements. */
export const deStockOpenings = pgTable(
  'de_stock_openings',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    stockItemId: uuid('stock_item_id')
      .notNull()
      .references(() => deStockItems.id, { onDelete: 'cascade' }),
    godownId: uuid('godown_id').references(() => deGodowns.id),
    batchId: uuid('batch_id').references(() => deStockBatches.id),
    financialYearId: uuid('financial_year_id'),
    qtyMilli: integer('qty_milli').notNull().default(0),
    ratePaise: paise('rate_paise').notNull().default(0),
    valuePaise: paise('value_paise').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('de_stock_openings_company_item_idx').on(t.tallyCompanyId, t.stockItemId)],
);

/** Stock line of a voucher (inward / outward quantity and value). */
export const deVoucherItems = pgTable(
  'de_voucher_items',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    voucherId: uuid('voucher_id')
      .notNull()
      .references(() => deVouchers.id, { onDelete: 'cascade' }),
    stockItemId: uuid('stock_item_id')
      .notNull()
      .references(() => deStockItems.id),
    godownId: uuid('godown_id').references(() => deGodowns.id),
    batchId: uuid('batch_id').references(() => deStockBatches.id),
    /** in | out */
    direction: text('direction').notNull(),
    qtyMilli: integer('qty_milli').notNull(),
    ratePaise: paise('rate_paise').notNull().default(0),
    discountPct: integer('discount_pct').notNull().default(0),
    discountPaise: paise('discount_paise').notNull().default(0),
    /** Taxable value of the line after discount. */
    amountPaise: paise('amount_paise').notNull().default(0),
    hsnCode: text('hsn_code'),
    gstRateBp: integer('gst_rate_bp').notNull().default(0),
    cgstPaise: paise('cgst_paise').notNull().default(0),
    sgstPaise: paise('sgst_paise').notNull().default(0),
    igstPaise: paise('igst_paise').notNull().default(0),
    cessPaise: paise('cess_paise').notNull().default(0),
    /** Sales / purchase ledger the line's value was posted to. */
    salesLedgerId: uuid('sales_ledger_id'),
    description: text('description'),
    position: integer('position').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('de_voucher_items_company_item_idx').on(t.tallyCompanyId, t.stockItemId),
    index('de_voucher_items_voucher_idx').on(t.voucherId),
    index('de_voucher_items_godown_idx').on(t.godownId),
  ],
);

// ── Payroll (AuditOS BookkeepingEmployee/PayHead/SalaryStructureLine/AttendanceRecord/PayrollRun/PayrollLine) ──

export const deEmployees = pgTable(
  'de_employees',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    name: text('name').notNull(),
    code: text('code'),
    employeeGroup: text('employee_group'),
    designation: text('designation'),
    dateOfJoining: text('date_of_joining'),
    dateOfLeaving: text('date_of_leaving'),
    pan: text('pan'),
    bankAccountNumber: text('bank_account_number'),
    bankIfsc: text('bank_ifsc'),
    department: text('department'),
    /** permanent | contract | trainee | … as the client's HR file says it */
    employmentType: text('employment_type'),
    uan: text('uan'),
    esiNumber: text('esi_number'),
    /** the payroll import that last created / updated this employee */
    lastImportId: uuid('last_import_id'),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  // Two employees may share a name (two "Murugan"s): the employee ID tells them apart. Without an ID, the name must
  // be unique (checked in the service).
  (t) => [
    uniqueIndex('de_employees_company_code_uq').on(t.tallyCompanyId, t.code),
    index('de_employees_company_name_idx').on(t.tallyCompanyId, t.name),
    index('de_employees_company_idx').on(t.tallyCompanyId),
  ],
);

/** A pay head — one payslip component, mapped to the ledger it posts to. Statutory rates live in percent_bp. */
export const dePayHeads = pgTable(
  'de_pay_heads',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    name: text('name').notNull(),
    /** earning | deduction | employer_contribution */
    headType: text('head_type').notNull(),
    /** flat | percent_of_basic | attendance */
    calcType: text('calc_type').notNull().default('flat'),
    valuePaise: paise('value_paise').notNull().default(0),
    percentBp: integer('percent_bp').notNull().default(0),
    /** pf | esi | pt | income_tax | null */
    statutory: text('statutory'),
    /** Expense ledger (earnings, employer contributions) or liability ledger (deductions). */
    ledgerId: uuid('ledger_id').references(() => deLedgers.id),
    /** Employer contributions only: the liability it is owed on (Dr ledger_id expense / Cr this). */
    payableLedgerId: uuid('payable_ledger_id').references(() => deLedgers.id),
    /** basic | hra | conveyance | special | other_allowance | overtime | bonus | incentive | reimbursement | pf | esi |
     *  pt | tds | advance | other_deduction | employer_pf | employer_esi | … — what the head is, for imports */
    component: text('component'),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_pay_heads_company_name_uq').on(t.tallyCompanyId, t.name)],
);

export const deSalaryStructureLines = pgTable(
  'de_salary_structure_lines',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => deEmployees.id, { onDelete: 'cascade' }),
    payHeadId: uuid('pay_head_id')
      .notNull()
      .references(() => dePayHeads.id),
    valuePaise: paise('value_paise').notNull().default(0),
    percentBp: integer('percent_bp').notNull().default(0),
    /** 'YYYY-MM-DD' the amount applies from; '' = from the start. A revision adds lines with a later date (history). */
    effectiveFrom: text('effective_from').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('de_salary_structure_lines_employee_head_from_uq').on(t.employeeId, t.payHeadId, t.effectiveFrom),
    index('de_salary_structure_lines_company_idx').on(t.tallyCompanyId),
  ],
);

export const deAttendanceRecords = pgTable(
  'de_attendance_records',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => deEmployees.id, { onDelete: 'cascade' }),
    /** 'YYYY-MM' */
    period: text('period').notNull(),
    payableDays: integer('payable_days').notNull().default(0),
    presentDays: integer('present_days').notNull().default(0),
    lopDays: integer('lop_days').notNull().default(0),
    paidLeaveDays: integer('paid_leave_days').notNull().default(0),
    unpaidLeaveDays: integer('unpaid_leave_days').notNull().default(0),
    holidays: integer('holidays').notNull().default(0),
    /** overtime in minutes (hours × 60) */
    overtimeMinutes: integer('overtime_minutes').notNull().default(0),
    sourceImportId: uuid('source_import_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('de_attendance_records_employee_period_uq').on(t.employeeId, t.period), index('de_attendance_records_company_period_idx').on(t.tallyCompanyId, t.period)],
);

export const dePayrollRuns = pgTable(
  'de_payroll_runs',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    /** 'YYYY-MM' */
    period: text('period').notNull(),
    /** draft | processed | needs_review | posted | cancelled — posted = approved and in Books */
    status: text('status').notNull().default('draft'),
    /** computed (attendance × salary structure) | register (the client's own finished salary register) */
    method: text('method').notNull().default('computed'),
    grossPaise: paise('gross_paise').notNull().default(0),
    deductionsPaise: paise('deductions_paise').notNull().default(0),
    employerPaise: paise('employer_paise').notNull().default(0),
    netPaise: paise('net_paise').notNull().default(0),
    employeeCount: integer('employee_count').notNull().default(0),
    /** The one consolidated salary voucher this run posted, once posted. */
    voucherId: uuid('voucher_id'),
    /** vouchers of earlier postings of this month, cancelled when it was corrected */
    previousVoucherIds: jsonb('previous_voucher_ids').$type<string[]>().notNull().default([]),
    salaryPayableLedgerId: uuid('salary_payable_ledger_id'),
    /** payroll imports (files) this month was built from */
    sourceImportIds: jsonb('source_import_ids').$type<string[]>().notNull().default([]),
    /** totals printed on the client's register: { gross, deductions, employer, net } in paise */
    sourceTotals: jsonb('source_totals').$type<Record<string, number> | null>(),
    /** problems found: [{ code, severity: 'block' | 'warn', message, employee_id? }] */
    issues: jsonb('issues').$type<{ code: string; severity: 'block' | 'warn'; message: string; employee_id?: string }[]>().notNull().default([]),
    processedByUserId: text('processed_by_user_id'),
    approvedByUserId: text('approved_by_user_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex('de_payroll_runs_company_period_uq').on(t.tallyCompanyId, t.period)],
);

export const dePayrollLines = pgTable(
  'de_payroll_lines',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    payrollRunId: uuid('payroll_run_id')
      .notNull()
      .references(() => dePayrollRuns.id, { onDelete: 'cascade' }),
    employeeId: uuid('employee_id')
      .notNull()
      .references(() => deEmployees.id),
    payHeadId: uuid('pay_head_id')
      .notNull()
      .references(() => dePayHeads.id),
    /** earning | deduction | employer_contribution */
    headType: text('head_type').notNull(),
    amountPaise: paise('amount_paise').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('de_payroll_lines_run_idx').on(t.payrollRunId), index('de_payroll_lines_company_employee_idx').on(t.tallyCompanyId, t.employeeId)],
);

/**
 * Money paid out of payroll liabilities. kind 'salary': one row per employee paid (a combined bank transfer is one
 * voucher shared by several rows), Dr Salary Payable / Cr bank or cash. kind 'statutory': PF / ESI / PT / TDS paid to
 * the government, Dr that liability / Cr bank. Never touches salary expense.
 */
export const dePayrollPayments = pgTable(
  'de_payroll_payments',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    payrollRunId: uuid('payroll_run_id').references(() => dePayrollRuns.id, { onDelete: 'cascade' }),
    /** salary | statutory */
    kind: text('kind').notNull().default('salary'),
    employeeId: uuid('employee_id').references(() => deEmployees.id),
    /** statutory payments: pf | esi | pt | income_tax */
    statutory: text('statutory'),
    /** the liability ledger the payment settles (Salary Payable, PF Payable…) */
    liabilityLedgerId: uuid('liability_ledger_id').references(() => deLedgers.id),
    amountPaise: paise('amount_paise').notNull(),
    paidOn: text('paid_on').notNull(),
    /** bank_transfer | upi | cheque | cash */
    method: text('method').notNull(),
    /** bank / cash ledger it was paid from */
    ledgerId: uuid('ledger_id').notNull().references(() => deLedgers.id),
    reference: text('reference'),
    voucherId: uuid('voucher_id'),
    createdByUserId: text('created_by_user_id'),
    createdAt: createdAt(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (t) => [index('de_payroll_payments_run_idx').on(t.payrollRunId), index('de_payroll_payments_company_idx').on(t.tallyCompanyId, t.kind)],
);

/**
 * One payroll file brought in (HR master, salary structure, attendance register, salary register), from a Client
 * Documents upload or the Payroll page. The same file (by content) is taken once per company.
 */
export const dePayrollImports = pgTable(
  'de_payroll_imports',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    /** employee_master | salary_structure | attendance | salary_register */
    kind: text('kind').notNull(),
    period: text('period'),
    fileName: text('file_name').notNull(),
    sha256: text('sha256').notNull(),
    /** the Client Documents file it came from, if any */
    documentId: uuid('document_id'),
    /** imported | needs_review | failed */
    status: text('status').notNull(),
    summary: jsonb('summary').$type<Record<string, unknown>>().notNull().default({}),
    issues: jsonb('issues').$type<{ code: string; severity: 'block' | 'warn'; message: string; row?: number }[]>().notNull().default([]),
    createdByUserId: text('created_by_user_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('de_payroll_imports_company_sha_uq').on(t.tallyCompanyId, t.sha256), index('de_payroll_imports_company_idx').on(t.tallyCompanyId, t.createdAt)],
);

/**
 * Screenshots → Data entry: which read capture (a Capnero `transactions` row — UPI screenshot, bill or WhatsApp
 * payment message) became which voucher in this company's books, or was skipped. One row per (company, capture).
 * A capture whose voucher is later cancelled goes back to waiting (the row is re-pointed when it is posted again).
 * `counterparty` + `ledger_id` remember the ledger chosen for that payee, to suggest it next time.
 */
export const deCapturePostings = pgTable(
  'de_capture_postings',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    status: text('status').notNull(), // 'posted' | 'skipped' | 'failed' (auto-post to Books could not post it; see error)
    voucherId: uuid('voucher_id').references(() => deVouchers.id, { onDelete: 'set null' }),
    counterparty: text('counterparty'),
    ledgerId: uuid('ledger_id').references(() => deLedgers.id, { onDelete: 'set null' }),
    createdByUserId: text('created_by_user_id'),
    /** Posted by the Ledger → Books sync (not by a person from the voucher form). */
    auto: boolean('auto').notNull().default(false),
    /** What the auto-posted voucher was built from: a different one means the entry changed and is re-posted. */
    fingerprint: text('fingerprint'),
    /** Why the auto-post failed (status 'failed'). */
    error: text('error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('de_capture_postings_company_txn_uq').on(t.tallyCompanyId, t.transactionId),
    index('de_capture_postings_company_counterparty_idx').on(t.tallyCompanyId, t.counterparty),
    index('de_capture_postings_voucher_idx').on(t.voucherId),
    // Looked up by entry alone (and by ledger), and needed for deleting an entry or a ledger without a full scan.
    index('de_capture_postings_txn_idx').on(t.transactionId),
    index('de_capture_postings_ledger_idx').on(t.ledgerId),
  ],
);

/** Tables that carry firm_id and need tenant isolation (kept in step with sql/rls.sql). */
export const DATA_ENTRY_TABLES = [
  'de_companies',
  'de_import_mappings',
  'de_import_runs',
  'de_client_reports',
  'de_financial_years',
  'de_groups',
  'de_ledgers',
  'de_voucher_types',
  'de_vouchers',
  'de_bank_statement_lines',
  'de_voucher_entries',
  'de_bill_allocations',
  'de_voucher_revisions',
  'de_bank_reconciliations',
  'de_bank_categorize_rules',
  'de_tax_rates',
  'de_settings',
  'de_backups',
  'de_capture_postings',
  'de_stock_groups',
  'de_stock_categories',
  'de_units',
  'de_godowns',
  'de_stock_items',
  'de_stock_batches',
  'de_stock_openings',
  'de_voucher_items',
  'de_employees',
  'de_pay_heads',
  'de_salary_structure_lines',
  'de_attendance_records',
  'de_payroll_runs',
  'de_payroll_lines',
] as const;

/**
 * Order → invoice conversions (Books → Purchase / Sales → Orders). One row per invoice made from a purchase or sales
 * order: the order stays untouched (a client document, or an order voucher typed in Books) and never posts; the
 * invoice is an ordinary Books voucher. The row keeps what was billed against which order line, the order-vs-invoice
 * differences the person confirmed, and any override of the order's remaining quantity / value.
 */
export const deOrderConversions = pgTable(
  'de_order_conversions',
  {
    id: id(),
    firmId: firmId(),
    tallyCompanyId: companyId(),
    /** purchase | sales */
    orderKind: text('order_kind').notNull(),
    /** document (a client document) | voucher (an order voucher in Books) */
    orderSource: text('order_source').notNull(),
    orderRefId: uuid('order_ref_id').notNull(),
    orderNumber: text('order_number'),
    invoiceVoucherId: uuid('invoice_voucher_id').notNull().references(() => deVouchers.id),
    /** the invoice's version when it was made from the order (a later Alter is detected by a different version) */
    invoiceVersion: integer('invoice_version').notNull().default(1),
    /** one per submit of the conversion form: a double click / retry finds the first one */
    idempotencyKey: text('idempotency_key').notNull(),
    /** [{ orderLine, description, qty, unit, ratePaise, discountPaise, taxablePaise, gstRateBp, cessPaise }] */
    lines: jsonb('lines').notNull(),
    /** [{ label, ledgerId, amountPaise, gstRateBp }] */
    charges: jsonb('charges').notNull().default([]),
    /** { taxablePaise, cgstPaise, sgstPaise, igstPaise, cessPaise, roundOffPaise, totalPaise } */
    totals: jsonb('totals').notNull(),
    /** the order-vs-invoice differences shown before the person confirmed */
    comparison: jsonb('comparison').notNull(),
    overrideReason: text('override_reason'),
    createdByUserId: text('created_by_user_id'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('de_order_conversions_idem_uq').on(t.firmId, t.idempotencyKey),
    uniqueIndex('de_order_conversions_invoice_uq').on(t.invoiceVoucherId),
    index('de_order_conversions_order_idx').on(t.tallyCompanyId, t.orderSource, t.orderRefId),
  ],
);
