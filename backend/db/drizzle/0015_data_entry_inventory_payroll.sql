-- Data entry: Inventory (stock masters, openings, voucher stock lines) and Payroll (employees, pay heads, salary
-- structures, attendance, payroll runs), ported from AuditOS. Same shape as the other de_ tables: firm_id + company_id + RLS.
CREATE TABLE IF NOT EXISTS "de_stock_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"parent_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_groups" ADD CONSTRAINT "de_stock_groups_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_groups" ADD CONSTRAINT "de_stock_groups_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_stock_groups_company_name_uq" ON "de_stock_groups" USING btree ("company_id","name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_stock_groups_company_idx" ON "de_stock_groups" USING btree ("company_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_stock_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_categories" ADD CONSTRAINT "de_stock_categories_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_categories" ADD CONSTRAINT "de_stock_categories_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_stock_categories_company_name_uq" ON "de_stock_categories" USING btree ("company_id","name");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"decimals" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_units" ADD CONSTRAINT "de_units_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_units" ADD CONSTRAINT "de_units_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_units_company_name_uq" ON "de_units" USING btree ("company_id","name");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_godowns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"parent_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_godowns" ADD CONSTRAINT "de_godowns_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_godowns" ADD CONSTRAINT "de_godowns_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_godowns_company_name_uq" ON "de_godowns" USING btree ("company_id","name");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_stock_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"stock_group_id" uuid,
	"category_id" uuid,
	"unit_id" uuid,
	"hsn_code" text,
	"gst_rate_bp" integer DEFAULT 0 NOT NULL,
	"reorder_level_milli" integer DEFAULT 0 NOT NULL,
	"standard_cost_paise" bigint DEFAULT 0 NOT NULL,
	"standard_price_paise" bigint DEFAULT 0 NOT NULL,
	"valuation_method" text DEFAULT 'avg' NOT NULL,
	"batch_tracking" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_items" ADD CONSTRAINT "de_stock_items_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_items" ADD CONSTRAINT "de_stock_items_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_items" ADD CONSTRAINT "de_stock_items_stock_group_id_de_stock_groups_id_fk" FOREIGN KEY ("stock_group_id") REFERENCES "public"."de_stock_groups"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_items" ADD CONSTRAINT "de_stock_items_category_id_de_stock_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."de_stock_categories"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_items" ADD CONSTRAINT "de_stock_items_unit_id_de_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."de_units"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_stock_items_company_name_uq" ON "de_stock_items" USING btree ("company_id","name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_stock_items_company_idx" ON "de_stock_items" USING btree ("company_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_stock_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"name" text NOT NULL,
	"mfg_date" text,
	"expiry_date" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_batches" ADD CONSTRAINT "de_stock_batches_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_batches" ADD CONSTRAINT "de_stock_batches_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_batches" ADD CONSTRAINT "de_stock_batches_stock_item_id_de_stock_items_id_fk" FOREIGN KEY ("stock_item_id") REFERENCES "public"."de_stock_items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_stock_batches_item_name_uq" ON "de_stock_batches" USING btree ("stock_item_id","name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_stock_batches_company_idx" ON "de_stock_batches" USING btree ("company_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_stock_openings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"godown_id" uuid,
	"batch_id" uuid,
	"financial_year_id" uuid,
	"qty_milli" integer DEFAULT 0 NOT NULL,
	"rate_paise" bigint DEFAULT 0 NOT NULL,
	"value_paise" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_openings" ADD CONSTRAINT "de_stock_openings_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_openings" ADD CONSTRAINT "de_stock_openings_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_openings" ADD CONSTRAINT "de_stock_openings_stock_item_id_de_stock_items_id_fk" FOREIGN KEY ("stock_item_id") REFERENCES "public"."de_stock_items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_openings" ADD CONSTRAINT "de_stock_openings_godown_id_de_godowns_id_fk" FOREIGN KEY ("godown_id") REFERENCES "public"."de_godowns"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_stock_openings" ADD CONSTRAINT "de_stock_openings_batch_id_de_stock_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."de_stock_batches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_stock_openings_company_item_idx" ON "de_stock_openings" USING btree ("company_id","stock_item_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_voucher_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"stock_item_id" uuid NOT NULL,
	"godown_id" uuid,
	"batch_id" uuid,
	"direction" text NOT NULL,
	"qty_milli" integer NOT NULL,
	"rate_paise" bigint DEFAULT 0 NOT NULL,
	"discount_pct" integer DEFAULT 0 NOT NULL,
	"discount_paise" bigint DEFAULT 0 NOT NULL,
	"amount_paise" bigint DEFAULT 0 NOT NULL,
	"hsn_code" text,
	"gst_rate_bp" integer DEFAULT 0 NOT NULL,
	"cgst_paise" bigint DEFAULT 0 NOT NULL,
	"sgst_paise" bigint DEFAULT 0 NOT NULL,
	"igst_paise" bigint DEFAULT 0 NOT NULL,
	"cess_paise" bigint DEFAULT 0 NOT NULL,
	"sales_ledger_id" uuid,
	"description" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_voucher_items" ADD CONSTRAINT "de_voucher_items_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_voucher_items" ADD CONSTRAINT "de_voucher_items_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_voucher_items" ADD CONSTRAINT "de_voucher_items_voucher_id_de_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."de_vouchers"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_voucher_items" ADD CONSTRAINT "de_voucher_items_stock_item_id_de_stock_items_id_fk" FOREIGN KEY ("stock_item_id") REFERENCES "public"."de_stock_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_voucher_items" ADD CONSTRAINT "de_voucher_items_godown_id_de_godowns_id_fk" FOREIGN KEY ("godown_id") REFERENCES "public"."de_godowns"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_voucher_items" ADD CONSTRAINT "de_voucher_items_batch_id_de_stock_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."de_stock_batches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_voucher_items_company_item_idx" ON "de_voucher_items" USING btree ("company_id","stock_item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_voucher_items_voucher_idx" ON "de_voucher_items" USING btree ("voucher_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_voucher_items_godown_idx" ON "de_voucher_items" USING btree ("godown_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text,
	"employee_group" text,
	"designation" text,
	"date_of_joining" text,
	"date_of_leaving" text,
	"pan" text,
	"bank_account_number" text,
	"bank_ifsc" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_employees" ADD CONSTRAINT "de_employees_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_employees" ADD CONSTRAINT "de_employees_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_employees_company_name_uq" ON "de_employees" USING btree ("company_id","name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_employees_company_idx" ON "de_employees" USING btree ("company_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_pay_heads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"head_type" text NOT NULL,
	"calc_type" text DEFAULT 'flat' NOT NULL,
	"value_paise" bigint DEFAULT 0 NOT NULL,
	"percent_bp" integer DEFAULT 0 NOT NULL,
	"statutory" text,
	"ledger_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_pay_heads" ADD CONSTRAINT "de_pay_heads_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_pay_heads" ADD CONSTRAINT "de_pay_heads_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_pay_heads" ADD CONSTRAINT "de_pay_heads_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_pay_heads_company_name_uq" ON "de_pay_heads" USING btree ("company_id","name");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_salary_structure_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"pay_head_id" uuid NOT NULL,
	"value_paise" bigint DEFAULT 0 NOT NULL,
	"percent_bp" integer DEFAULT 0 NOT NULL,
	"effective_from" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_salary_structure_lines" ADD CONSTRAINT "de_salary_structure_lines_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_salary_structure_lines" ADD CONSTRAINT "de_salary_structure_lines_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_salary_structure_lines" ADD CONSTRAINT "de_salary_structure_lines_employee_id_de_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."de_employees"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_salary_structure_lines" ADD CONSTRAINT "de_salary_structure_lines_pay_head_id_de_pay_heads_id_fk" FOREIGN KEY ("pay_head_id") REFERENCES "public"."de_pay_heads"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_salary_structure_lines_employee_head_uq" ON "de_salary_structure_lines" USING btree ("employee_id","pay_head_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_salary_structure_lines_company_idx" ON "de_salary_structure_lines" USING btree ("company_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_attendance_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"period" text NOT NULL,
	"payable_days" integer DEFAULT 0 NOT NULL,
	"present_days" integer DEFAULT 0 NOT NULL,
	"lop_days" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_attendance_records" ADD CONSTRAINT "de_attendance_records_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_attendance_records" ADD CONSTRAINT "de_attendance_records_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_attendance_records" ADD CONSTRAINT "de_attendance_records_employee_id_de_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."de_employees"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_attendance_records_employee_period_uq" ON "de_attendance_records" USING btree ("employee_id","period");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_attendance_records_company_period_idx" ON "de_attendance_records" USING btree ("company_id","period");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_payroll_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"period" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"gross_paise" bigint DEFAULT 0 NOT NULL,
	"deductions_paise" bigint DEFAULT 0 NOT NULL,
	"net_paise" bigint DEFAULT 0 NOT NULL,
	"voucher_id" uuid,
	"processed_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_runs" ADD CONSTRAINT "de_payroll_runs_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_runs" ADD CONSTRAINT "de_payroll_runs_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_payroll_runs_company_period_uq" ON "de_payroll_runs" USING btree ("company_id","period");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "de_payroll_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"payroll_run_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"pay_head_id" uuid NOT NULL,
	"head_type" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_lines" ADD CONSTRAINT "de_payroll_lines_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_lines" ADD CONSTRAINT "de_payroll_lines_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_lines" ADD CONSTRAINT "de_payroll_lines_payroll_run_id_de_payroll_runs_id_fk" FOREIGN KEY ("payroll_run_id") REFERENCES "public"."de_payroll_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_lines" ADD CONSTRAINT "de_payroll_lines_employee_id_de_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."de_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_lines" ADD CONSTRAINT "de_payroll_lines_pay_head_id_de_pay_heads_id_fk" FOREIGN KEY ("pay_head_id") REFERENCES "public"."de_pay_heads"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_payroll_lines_run_idx" ON "de_payroll_lines" USING btree ("payroll_run_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_payroll_lines_company_employee_idx" ON "de_payroll_lines" USING btree ("company_id","employee_id");
