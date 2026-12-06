-- Payroll automation: employee HR fields, salary-structure history, richer attendance, payroll runs that go through
-- review → approval → one consolidated salary voucher, salary / statutory payments, and payroll file imports.

-- Employees: HR fields; two employees may share a name (the employee ID tells them apart).
ALTER TABLE "de_employees" ADD COLUMN IF NOT EXISTS "department" text;--> statement-breakpoint
ALTER TABLE "de_employees" ADD COLUMN IF NOT EXISTS "employment_type" text;--> statement-breakpoint
ALTER TABLE "de_employees" ADD COLUMN IF NOT EXISTS "uan" text;--> statement-breakpoint
ALTER TABLE "de_employees" ADD COLUMN IF NOT EXISTS "esi_number" text;--> statement-breakpoint
ALTER TABLE "de_employees" ADD COLUMN IF NOT EXISTS "last_import_id" uuid;--> statement-breakpoint
DROP INDEX IF EXISTS "de_employees_company_name_uq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_employees_company_code_uq" ON "de_employees" USING btree ("company_id","code");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_employees_company_name_idx" ON "de_employees" USING btree ("company_id","name");--> statement-breakpoint

-- Pay heads: an employer contribution's liability ledger, and what the head is (for imports).
ALTER TABLE "de_pay_heads" ADD COLUMN IF NOT EXISTS "payable_ledger_id" uuid;--> statement-breakpoint
ALTER TABLE "de_pay_heads" ADD COLUMN IF NOT EXISTS "component" text;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_pay_heads" ADD CONSTRAINT "de_pay_heads_payable_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("payable_ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint

-- Salary structure keeps its history: one line per (employee, pay head, effective from).
UPDATE "de_salary_structure_lines" SET "effective_from" = '' WHERE "effective_from" IS NULL;--> statement-breakpoint
ALTER TABLE "de_salary_structure_lines" ALTER COLUMN "effective_from" SET DEFAULT '';--> statement-breakpoint
ALTER TABLE "de_salary_structure_lines" ALTER COLUMN "effective_from" SET NOT NULL;--> statement-breakpoint
DROP INDEX IF EXISTS "de_salary_structure_lines_employee_head_uq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_salary_structure_lines_employee_head_from_uq" ON "de_salary_structure_lines" USING btree ("employee_id","pay_head_id","effective_from");--> statement-breakpoint

-- Attendance register detail.
ALTER TABLE "de_attendance_records" ADD COLUMN IF NOT EXISTS "paid_leave_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "de_attendance_records" ADD COLUMN IF NOT EXISTS "unpaid_leave_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "de_attendance_records" ADD COLUMN IF NOT EXISTS "holidays" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "de_attendance_records" ADD COLUMN IF NOT EXISTS "overtime_minutes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "de_attendance_records" ADD COLUMN IF NOT EXISTS "source_import_id" uuid;--> statement-breakpoint

-- Payroll runs: method, totals, review issues, approval, correction history.
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "method" text DEFAULT 'computed' NOT NULL;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "employer_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "employee_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "previous_voucher_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "salary_payable_ledger_id" uuid;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "source_import_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "source_totals" jsonb;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "issues" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "approved_by_user_id" text;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "de_payroll_runs" ADD COLUMN IF NOT EXISTS "cancel_reason" text;--> statement-breakpoint

-- Salary and statutory payments.
CREATE TABLE IF NOT EXISTS "de_payroll_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"payroll_run_id" uuid,
	"kind" text DEFAULT 'salary' NOT NULL,
	"employee_id" uuid,
	"statutory" text,
	"liability_ledger_id" uuid,
	"amount_paise" bigint NOT NULL,
	"paid_on" text NOT NULL,
	"method" text NOT NULL,
	"ledger_id" uuid NOT NULL,
	"reference" text,
	"voucher_id" uuid,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_payments" ADD CONSTRAINT "de_payroll_payments_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_payments" ADD CONSTRAINT "de_payroll_payments_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_payments" ADD CONSTRAINT "de_payroll_payments_payroll_run_id_de_payroll_runs_id_fk" FOREIGN KEY ("payroll_run_id") REFERENCES "public"."de_payroll_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_payments" ADD CONSTRAINT "de_payroll_payments_employee_id_de_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."de_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_payments" ADD CONSTRAINT "de_payroll_payments_liability_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("liability_ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_payments" ADD CONSTRAINT "de_payroll_payments_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_payroll_payments_run_idx" ON "de_payroll_payments" USING btree ("payroll_run_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_payroll_payments_company_idx" ON "de_payroll_payments" USING btree ("company_id","kind");--> statement-breakpoint

-- Payroll files brought in.
CREATE TABLE IF NOT EXISTS "de_payroll_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"period" text,
	"file_name" text NOT NULL,
	"sha256" text NOT NULL,
	"document_id" uuid,
	"status" text NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_imports" ADD CONSTRAINT "de_payroll_imports_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "de_payroll_imports" ADD CONSTRAINT "de_payroll_imports_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_payroll_imports_company_sha_uq" ON "de_payroll_imports" USING btree ("company_id","sha256");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_payroll_imports_company_idx" ON "de_payroll_imports" USING btree ("company_id","created_at");
