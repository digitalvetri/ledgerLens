-- 0012: Data entry — double-entry books per client company (port of AuditOS "Data entry", without Inventory/Payroll).
-- New tables only; nothing existing is changed. RLS policies are applied by sql/rls.sql.
CREATE TABLE IF NOT EXISTS "de_backups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"label" text NOT NULL,
	"payload_json" text NOT NULL,
	"size_bytes" integer DEFAULT 0 NOT NULL,
	"voucher_count" integer DEFAULT 0 NOT NULL,
	"ledger_count" integer DEFAULT 0 NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_bank_categorize_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"match_pattern" text NOT NULL,
	"counter_ledger_id" uuid NOT NULL,
	"direction" text DEFAULT 'auto' NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"source" text DEFAULT 'user' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_bank_reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"bank_ledger_id" uuid NOT NULL,
	"statement_date" text NOT NULL,
	"book_balance_paise" bigint NOT NULL,
	"statement_balance_paise" bigint NOT NULL,
	"difference_paise" bigint NOT NULL,
	"matched_count" integer DEFAULT 0 NOT NULL,
	"unmatched_count" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"reconciled_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_bank_statement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"bank_ledger_id" uuid NOT NULL,
	"date" text NOT NULL,
	"description" text NOT NULL,
	"ref_number" text,
	"debit_paise" bigint DEFAULT 0 NOT NULL,
	"credit_paise" bigint DEFAULT 0 NOT NULL,
	"balance_paise" bigint,
	"import_batch" text,
	"status" text DEFAULT 'unmatched' NOT NULL,
	"matched_at" timestamp with time zone,
	"matched_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_bill_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"voucher_entry_id" uuid NOT NULL,
	"ledger_id" uuid NOT NULL,
	"bill_ref" text NOT NULL,
	"method" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"due_date" text,
	"date" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_client_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"from" text NOT NULL,
	"to" text NOT NULL,
	"period_label" text NOT NULL,
	"sections_json" jsonb NOT NULL,
	"storage_path" text NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"sent_to" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"name" text NOT NULL,
	"mailing_name" text,
	"address" text,
	"country" text DEFAULT 'India' NOT NULL,
	"state" text,
	"pin" text,
	"phone" text,
	"email" text,
	"website" text,
	"base_currency" text DEFAULT 'INR' NOT NULL,
	"export_under_lut" boolean DEFAULT false NOT NULL,
	"gst_registration_type" text DEFAULT 'regular' NOT NULL,
	"gstin" text,
	"pan" text,
	"tan" text,
	"fy_begin_month" integer DEFAULT 4 NOT NULL,
	"books_begin_from" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"client_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_financial_years" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"label" text NOT NULL,
	"start_date" text NOT NULL,
	"end_date" text NOT NULL,
	"closed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"parent_group_id" uuid,
	"nature" text NOT NULL,
	"affects_pl" boolean DEFAULT false NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_import_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"sheet_name" text NOT NULL,
	"target" text NOT NULL,
	"header_row" integer DEFAULT 1 NOT NULL,
	"column_map_json" jsonb NOT NULL,
	"date_format" text DEFAULT 'DD/MM/YYYY' NOT NULL,
	"currency_aliases_json" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_import_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"target" text NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"mapping_id" uuid NOT NULL,
	"mapping_version" integer NOT NULL,
	"rows_scanned" integer NOT NULL,
	"rows_derived" integer NOT NULL,
	"vouchers_created" integer DEFAULT 0 NOT NULL,
	"vouchers_skipped" integer DEFAULT 0 NOT NULL,
	"vouchers_updated" integer DEFAULT 0 NOT NULL,
	"ledgers_created" integer DEFAULT 0 NOT NULL,
	"total_paise" bigint DEFAULT 0 NOT NULL,
	"currencies_json" jsonb NOT NULL,
	"summary_json" jsonb NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_ledgers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"group_id" uuid NOT NULL,
	"opening_balance_paise" bigint DEFAULT 0 NOT NULL,
	"opening_balance_type" text DEFAULT 'dr' NOT NULL,
	"opening_balance_as_of_fy_id" uuid,
	"address" text,
	"contact" text,
	"gstin" text,
	"pan" text,
	"state" text,
	"gst_registration_type" text,
	"credit_period_days" integer,
	"bank_account_name" text,
	"bank_account_number" text,
	"bank_ifsc" text,
	"tax_config_json" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value_json" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_tax_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"tax_type" text NOT NULL,
	"name" text NOT NULL,
	"hsn_code" text,
	"sac_code" text,
	"section" text,
	"rate_bp" integer DEFAULT 0 NOT NULL,
	"cess_bp" integer DEFAULT 0 NOT NULL,
	"threshold_paise" bigint,
	"effective_from" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_voucher_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"ledger_id" uuid NOT NULL,
	"entry_type" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"foreign_amount_minor" bigint,
	"exchange_rate" numeric(18, 8),
	"narration" text,
	"position" integer DEFAULT 0 NOT NULL,
	"is_party_ledger" boolean DEFAULT false NOT NULL,
	"cost_centre" text,
	"bank_date" text,
	"reconciled_at" timestamp with time zone,
	"reconciled_by_user_id" text,
	"bank_statement_line_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "de_voucher_entries_statement_line_uq" UNIQUE("bank_statement_line_id")
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_voucher_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"action" text NOT NULL,
	"before_json" text,
	"after_json" text,
	"actor_user_id" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_voucher_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"numbering_method" text DEFAULT 'auto' NOT NULL,
	"prefix" text,
	"suffix" text,
	"start_number" integer DEFAULT 1 NOT NULL,
	"current_number" integer DEFAULT 0 NOT NULL,
	"affects_accounts" boolean DEFAULT true NOT NULL,
	"affects_stock" boolean DEFAULT false NOT NULL,
	"is_order" boolean DEFAULT false NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"financial_year_id" uuid NOT NULL,
	"voucher_type_id" uuid NOT NULL,
	"voucher_type_code" text NOT NULL,
	"voucher_number" text NOT NULL,
	"date" text NOT NULL,
	"reference_number" text,
	"reference_date" text,
	"narration" text,
	"party_ledger_id" uuid,
	"place_of_supply" text,
	"status" text DEFAULT 'active' NOT NULL,
	"total_debit_paise" bigint DEFAULT 0 NOT NULL,
	"total_credit_paise" bigint DEFAULT 0 NOT NULL,
	"taxable_value_paise" bigint DEFAULT 0 NOT NULL,
	"cgst_paise" bigint DEFAULT 0 NOT NULL,
	"sgst_paise" bigint DEFAULT 0 NOT NULL,
	"igst_paise" bigint DEFAULT 0 NOT NULL,
	"cess_paise" bigint DEFAULT 0 NOT NULL,
	"round_off_paise" bigint DEFAULT 0 NOT NULL,
	"grand_total_paise" bigint DEFAULT 0 NOT NULL,
	"due_date" text,
	"currency" text DEFAULT 'INR' NOT NULL,
	"exchange_rate" numeric(18, 8),
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"modified_by_user_id" text,
	"cancelled_by_user_id" text,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);--> statement-breakpoint
ALTER TABLE "de_backups" ADD CONSTRAINT "de_backups_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_backups" ADD CONSTRAINT "de_backups_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bank_categorize_rules" ADD CONSTRAINT "de_bank_categorize_rules_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bank_categorize_rules" ADD CONSTRAINT "de_bank_categorize_rules_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bank_categorize_rules" ADD CONSTRAINT "de_bank_categorize_rules_counter_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("counter_ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bank_reconciliations" ADD CONSTRAINT "de_bank_reconciliations_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bank_reconciliations" ADD CONSTRAINT "de_bank_reconciliations_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bank_reconciliations" ADD CONSTRAINT "de_bank_reconciliations_bank_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("bank_ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bank_statement_lines" ADD CONSTRAINT "de_bank_statement_lines_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bank_statement_lines" ADD CONSTRAINT "de_bank_statement_lines_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bank_statement_lines" ADD CONSTRAINT "de_bank_statement_lines_bank_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("bank_ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bill_allocations" ADD CONSTRAINT "de_bill_allocations_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bill_allocations" ADD CONSTRAINT "de_bill_allocations_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bill_allocations" ADD CONSTRAINT "de_bill_allocations_voucher_id_de_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."de_vouchers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bill_allocations" ADD CONSTRAINT "de_bill_allocations_voucher_entry_id_de_voucher_entries_id_fk" FOREIGN KEY ("voucher_entry_id") REFERENCES "public"."de_voucher_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_bill_allocations" ADD CONSTRAINT "de_bill_allocations_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_client_reports" ADD CONSTRAINT "de_client_reports_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_client_reports" ADD CONSTRAINT "de_client_reports_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_companies" ADD CONSTRAINT "de_companies_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_companies" ADD CONSTRAINT "de_companies_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_financial_years" ADD CONSTRAINT "de_financial_years_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_financial_years" ADD CONSTRAINT "de_financial_years_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_groups" ADD CONSTRAINT "de_groups_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_groups" ADD CONSTRAINT "de_groups_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_import_mappings" ADD CONSTRAINT "de_import_mappings_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_import_mappings" ADD CONSTRAINT "de_import_mappings_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_import_runs" ADD CONSTRAINT "de_import_runs_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_import_runs" ADD CONSTRAINT "de_import_runs_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_import_runs" ADD CONSTRAINT "de_import_runs_mapping_id_de_import_mappings_id_fk" FOREIGN KEY ("mapping_id") REFERENCES "public"."de_import_mappings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_ledgers" ADD CONSTRAINT "de_ledgers_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_ledgers" ADD CONSTRAINT "de_ledgers_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_ledgers" ADD CONSTRAINT "de_ledgers_group_id_de_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."de_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_ledgers" ADD CONSTRAINT "de_ledgers_opening_balance_as_of_fy_id_de_financial_years_id_fk" FOREIGN KEY ("opening_balance_as_of_fy_id") REFERENCES "public"."de_financial_years"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_settings" ADD CONSTRAINT "de_settings_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_settings" ADD CONSTRAINT "de_settings_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_tax_rates" ADD CONSTRAINT "de_tax_rates_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_tax_rates" ADD CONSTRAINT "de_tax_rates_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_voucher_entries" ADD CONSTRAINT "de_voucher_entries_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_voucher_entries" ADD CONSTRAINT "de_voucher_entries_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_voucher_entries" ADD CONSTRAINT "de_voucher_entries_voucher_id_de_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."de_vouchers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_voucher_entries" ADD CONSTRAINT "de_voucher_entries_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_voucher_entries" ADD CONSTRAINT "de_voucher_entries_bank_statement_line_id_de_bank_statement_lines_id_fk" FOREIGN KEY ("bank_statement_line_id") REFERENCES "public"."de_bank_statement_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_voucher_revisions" ADD CONSTRAINT "de_voucher_revisions_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_voucher_revisions" ADD CONSTRAINT "de_voucher_revisions_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_voucher_revisions" ADD CONSTRAINT "de_voucher_revisions_voucher_id_de_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."de_vouchers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_voucher_types" ADD CONSTRAINT "de_voucher_types_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_voucher_types" ADD CONSTRAINT "de_voucher_types_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_vouchers" ADD CONSTRAINT "de_vouchers_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_vouchers" ADD CONSTRAINT "de_vouchers_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_vouchers" ADD CONSTRAINT "de_vouchers_financial_year_id_de_financial_years_id_fk" FOREIGN KEY ("financial_year_id") REFERENCES "public"."de_financial_years"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_vouchers" ADD CONSTRAINT "de_vouchers_voucher_type_id_de_voucher_types_id_fk" FOREIGN KEY ("voucher_type_id") REFERENCES "public"."de_voucher_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_vouchers" ADD CONSTRAINT "de_vouchers_party_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("party_ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_backups_company_created_idx" ON "de_backups" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_bank_categorize_rules_company_enabled_priority_idx" ON "de_bank_categorize_rules" USING btree ("company_id","enabled","priority");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_bank_reconciliations_company_ledger_date_idx" ON "de_bank_reconciliations" USING btree ("company_id","bank_ledger_id","statement_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_bank_statement_lines_company_ledger_date_idx" ON "de_bank_statement_lines" USING btree ("company_id","bank_ledger_id","date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_bill_allocations_company_ledger_ref_idx" ON "de_bill_allocations" USING btree ("company_id","ledger_id","bill_ref");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_bill_allocations_voucher_idx" ON "de_bill_allocations" USING btree ("voucher_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_client_reports_company_created_idx" ON "de_client_reports" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_companies_firm_name_uq" ON "de_companies" USING btree ("firm_id","name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_companies_firm_idx" ON "de_companies" USING btree ("firm_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_financial_years_company_label_uq" ON "de_financial_years" USING btree ("company_id","label");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_financial_years_company_idx" ON "de_financial_years" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_groups_company_name_uq" ON "de_groups" USING btree ("company_id","name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_groups_company_idx" ON "de_groups" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_groups_parent_idx" ON "de_groups" USING btree ("parent_group_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_import_mappings_company_target_uq" ON "de_import_mappings" USING btree ("company_id","target");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_import_mappings_company_idx" ON "de_import_mappings" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_import_runs_company_created_idx" ON "de_import_runs" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_import_runs_mapping_idx" ON "de_import_runs" USING btree ("mapping_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_ledgers_company_name_uq" ON "de_ledgers" USING btree ("company_id","name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_ledgers_company_idx" ON "de_ledgers" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_ledgers_group_idx" ON "de_ledgers" USING btree ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_settings_company_key_uq" ON "de_settings" USING btree ("company_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_tax_rates_company_type_name_uq" ON "de_tax_rates" USING btree ("company_id","tax_type","name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_tax_rates_company_type_idx" ON "de_tax_rates" USING btree ("company_id","tax_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_voucher_entries_company_ledger_idx" ON "de_voucher_entries" USING btree ("company_id","ledger_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_voucher_entries_voucher_idx" ON "de_voucher_entries" USING btree ("voucher_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_voucher_entries_ledger_idx" ON "de_voucher_entries" USING btree ("ledger_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_voucher_revisions_company_created_idx" ON "de_voucher_revisions" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_voucher_revisions_voucher_idx" ON "de_voucher_revisions" USING btree ("voucher_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_voucher_types_company_name_uq" ON "de_voucher_types" USING btree ("company_id","name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_voucher_types_company_code_idx" ON "de_voucher_types" USING btree ("company_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_vouchers_company_type_number_uq" ON "de_vouchers" USING btree ("company_id","voucher_type_id","voucher_number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_vouchers_company_date_idx" ON "de_vouchers" USING btree ("company_id","date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_vouchers_company_type_date_idx" ON "de_vouchers" USING btree ("company_id","voucher_type_code","date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_vouchers_company_party_idx" ON "de_vouchers" USING btree ("company_id","party_ledger_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_vouchers_fy_idx" ON "de_vouchers" USING btree ("financial_year_id");
