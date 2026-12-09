-- 0007 Books & Tally (ADR 0006). Idempotent: every statement can run twice; no existing data is deleted.
DO $$ BEGIN CREATE TYPE "public"."account_source" AS ENUM('auto', 'bank_match', 'manual'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."bank_account_kind" AS ENUM('bank', 'cash'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."capture_kind" AS ENUM('image', 'text', 'document'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."entry_source" AS ENUM('screenshot', 'bill', 'text', 'manual'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."ops_kind" AS ENUM('backup', 'restore_test', 'health_check'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."ops_status" AS ENUM('running', 'ok', 'warning', 'failed'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."pay_mode" AS ENUM('cash', 'upi', 'card', 'bank_transfer', 'cheque', 'unknown'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."proof_kind" AS ENUM('screenshot', 'bill', 'text'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."share_mode" AS ENUM('live', 'snapshot'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."statement_file_kind" AS ENUM('csv', 'xlsx', 'pdf_text', 'pdf_scanned', 'image'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."statement_parse_status" AS ENUM('queued', 'parsed', 'needs_mapping', 'needs_account', 'needs_password', 'awaiting_key', 'extracting', 'failed'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."statement_source" AS ENUM('upload', 'whatsapp'); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
ALTER TYPE "public"."capture_status" ADD VALUE IF NOT EXISTS 'not_entry';
--> statement-breakpoint
ALTER TYPE "public"."capture_status" ADD VALUE IF NOT EXISTS 'statement';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bank_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"kind" "bank_account_kind" DEFAULT 'bank' NOT NULL,
	"bank_name" text NOT NULL,
	"account_masked" text,
	"last4" char(4),
	"ifsc" text,
	"nickname" text,
	"opening_balance_paise" bigint DEFAULT 0 NOT NULL,
	"opening_date" date,
	"pdf_password_enc" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_accounts_last4_digits" CHECK ("bank_accounts"."last4" is null or "bank_accounts"."last4" ~ '^[0-9]{4}$'),
	CONSTRAINT "bank_accounts_ifsc_format" CHECK ("bank_accounts"."ifsc" is null or "bank_accounts"."ifsc" ~ '^[A-Z]{4}0[A-Z0-9]{6}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "entry_proofs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"capture_id" uuid NOT NULL,
	"kind" "proof_kind" NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ops_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "ops_kind" NOT NULL,
	"status" "ops_status" DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"triggered_by" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "report_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"account_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"version" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"pdf_key" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_snapshots_period_order" CHECK ("report_snapshots"."period_to" >= "report_snapshots"."period_from"),
	CONSTRAINT "report_snapshots_version_pos" CHECK ("report_snapshots"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "share_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"mode" "share_mode" NOT NULL,
	"snapshot_id" uuid,
	"period_from" date,
	"period_to" date,
	"period_preset" text,
	"account_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"allow_period_change" boolean DEFAULT false NOT NULL,
	"pin_hash" text,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"show_proofs" boolean DEFAULT true NOT NULL,
	"view_count" integer DEFAULT 0 NOT NULL,
	"last_viewed_at" timestamp with time zone,
	"pdf_key" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "share_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "share_links_snapshot_has_id" CHECK ("share_links"."mode" <> 'snapshot' or "share_links"."snapshot_id" is not null),
	CONSTRAINT "share_links_live_has_scope" CHECK ("share_links"."mode" <> 'live' or "share_links"."period_preset" is not null or ("share_links"."period_from" is not null and "share_links"."period_to" is not null)),
	CONSTRAINT "share_links_period_order" CHECK ("share_links"."period_from" is null or "share_links"."period_to" is null or "share_links"."period_to" >= "share_links"."period_from"),
	CONSTRAINT "share_links_view_count_nonneg" CHECK ("share_links"."view_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "transactions" ALTER COLUMN "capture_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "bank_lines" ADD COLUMN IF NOT EXISTS "bank_account_id" uuid;
--> statement-breakpoint
ALTER TABLE "bank_lines" ADD COLUMN IF NOT EXISTS "line_hash" text;
--> statement-breakpoint
ALTER TABLE "bank_lines" ADD COLUMN IF NOT EXISTS "ignore_reason" text;
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "bank_account_id" uuid;
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "source" "statement_source" DEFAULT 'upload' NOT NULL;
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "capture_id" uuid;
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "file_kind" "statement_file_kind";
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "file_name" text;
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "parse_status" "statement_parse_status" DEFAULT 'parsed' NOT NULL;
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "parse_error" text;
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "opening_balance_paise" bigint;
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "closing_balance_paise" bigint;
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "model_used" text;
--> statement-breakpoint
ALTER TABLE "bank_statements" ADD COLUMN IF NOT EXISTS "uploaded_by" text;
--> statement-breakpoint
ALTER TABLE "captures" ADD COLUMN IF NOT EXISTS "kind" "capture_kind" DEFAULT 'image' NOT NULL;
--> statement-breakpoint
ALTER TABLE "captures" ADD COLUMN IF NOT EXISTS "text_body" text;
--> statement-breakpoint
ALTER TABLE "captures" ADD COLUMN IF NOT EXISTS "document_name" text;
--> statement-breakpoint
ALTER TABLE "captures" ADD COLUMN IF NOT EXISTS "document_mime" text;
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "source" "entry_source" DEFAULT 'screenshot' NOT NULL;
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "bill_no" text;
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "pay_mode" "pay_mode" DEFAULT 'unknown' NOT NULL;
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "card_last4" char(4);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "account_id" uuid;
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "account_source" "account_source" DEFAULT 'auto' NOT NULL;
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "party_name" text;
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "narration" text;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "entry_proofs" ADD CONSTRAINT "entry_proofs_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "entry_proofs" ADD CONSTRAINT "entry_proofs_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "entry_proofs" ADD CONSTRAINT "entry_proofs_capture_id_captures_id_fk" FOREIGN KEY ("capture_id") REFERENCES "public"."captures"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "report_snapshots" ADD CONSTRAINT "report_snapshots_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "share_links" ADD CONSTRAINT "share_links_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "share_links" ADD CONSTRAINT "share_links_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "share_links" ADD CONSTRAINT "share_links_snapshot_id_report_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."report_snapshots"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bank_accounts_firm_client_idx" ON "bank_accounts" USING btree ("firm_id","client_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bank_accounts_client_last4_uq" ON "bank_accounts" USING btree ("firm_id","client_id","last4") WHERE "bank_accounts"."last4" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bank_accounts_one_cash_uq" ON "bank_accounts" USING btree ("client_id") WHERE "bank_accounts"."kind" = 'cash';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "entry_proofs_txn_capture_uq" ON "entry_proofs" USING btree ("transaction_id","capture_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "entry_proofs_one_primary_uq" ON "entry_proofs" USING btree ("transaction_id") WHERE "entry_proofs"."is_primary";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "entry_proofs_capture_idx" ON "entry_proofs" USING btree ("capture_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "entry_proofs_firm_idx" ON "entry_proofs" USING btree ("firm_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ops_runs_kind_started_idx" ON "ops_runs" USING btree ("kind","started_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_snapshots_scope_idx" ON "report_snapshots" USING btree ("firm_id","client_id","period_from","period_to");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "share_links_firm_client_idx" ON "share_links" USING btree ("firm_id","client_id","created_at");
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_capture_id_captures_id_fk" FOREIGN KEY ("capture_id") REFERENCES "public"."captures"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transactions" ADD CONSTRAINT "transactions_account_id_bank_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bank_lines_firm_account_posted_idx" ON "bank_lines" USING btree ("firm_id","bank_account_id","posted_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bank_lines_txn_idx" ON "bank_lines" USING btree ("transaction_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stmts_firm_client_account_idx" ON "bank_statements" USING btree ("firm_id","client_id","bank_account_id","period_end");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stmts_firm_parse_status_idx" ON "bank_statements" USING btree ("firm_id","parse_status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "captures_firm_client_kind_idx" ON "captures" USING btree ("firm_id","client_id","kind","message_ts");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "txn_firm_client_account_at_idx" ON "transactions" USING btree ("firm_id","client_id","account_id","txn_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "txn_firm_client_amount_idx" ON "transactions" USING btree ("firm_id","client_id","amount_paise");
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "bank_statements" ADD CONSTRAINT "stmts_period_order" CHECK ("bank_statements"."period_start" is null or "bank_statements"."period_end" is null or "bank_statements"."period_end" >= "bank_statements"."period_start"); EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "bank_statements" ADD CONSTRAINT "stmts_row_count_nonneg" CHECK ("bank_statements"."row_count" >= 0); EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "captures" ADD CONSTRAINT "captures_text_has_body" CHECK ("captures"."kind" <> 'text' or "captures"."text_body" is not null); EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "captures" ADD CONSTRAINT "captures_bytes_nonneg" CHECK ("captures"."bytes" is null or "captures"."bytes" >= 0); EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
-- ================================================================ backfill (ADR 0006); every step is re-runnable
-- 1. One Cash account per client.
INSERT INTO "bank_accounts" ("firm_id","client_id","kind","bank_name","is_default")
SELECT c."firm_id", c."id", 'cash', 'Cash', false FROM "clients" c
WHERE NOT EXISTS (SELECT 1 FROM "bank_accounts" a WHERE a."client_id" = c."id" AND a."kind" = 'cash');--> statement-breakpoint
-- 2. A bank account per distinct (client, last-4 or bank name) of existing statements.
INSERT INTO "bank_accounts" ("firm_id","client_id","kind","bank_name","account_masked","last4")
SELECT DISTINCT ON (s."client_id", coalesce(substring(s."account_masked" from '([0-9]{4})\D*$'), lower(s."bank_name")))
  s."firm_id", s."client_id", 'bank', s."bank_name", s."account_masked", substring(s."account_masked" from '([0-9]{4})\D*$')
FROM "bank_statements" s
WHERE s."bank_account_id" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "bank_accounts" a WHERE a."client_id" = s."client_id" AND a."kind" = 'bank' AND (
      a."last4" = substring(s."account_masked" from '([0-9]{4})\D*$')
      OR (substring(s."account_masked" from '([0-9]{4})\D*$') IS NULL AND a."last4" IS NULL AND lower(a."bank_name") = lower(s."bank_name"))))
ORDER BY s."client_id", coalesce(substring(s."account_masked" from '([0-9]{4})\D*$'), lower(s."bank_name")), s."created_at";--> statement-breakpoint
UPDATE "bank_statements" s SET "bank_account_id" = a."id", "file_kind" = coalesce(s."file_kind",
    CASE WHEN s."file_key" ILIKE '%.xlsx' THEN 'xlsx'::statement_file_kind ELSE 'csv'::statement_file_kind END)
FROM "bank_accounts" a
WHERE s."bank_account_id" IS NULL AND a."client_id" = s."client_id" AND a."kind" = 'bank' AND (
  a."last4" = substring(s."account_masked" from '([0-9]{4})\D*$')
  OR (substring(s."account_masked" from '([0-9]{4})\D*$') IS NULL AND a."last4" IS NULL AND lower(a."bank_name") = lower(s."bank_name")));--> statement-breakpoint
-- 3. Lines inherit the statement's account; legacy lines get a unique legacy hash (content dedupe applies to new uploads).
UPDATE "bank_lines" l SET "bank_account_id" = s."bank_account_id"
FROM "bank_statements" s WHERE l."statement_id" = s."id" AND l."bank_account_id" IS NULL;--> statement-breakpointUPDATE "bank_lines" SET "line_hash" = 'legacy-' || "id"::text WHERE "line_hash" IS NULL;--> statement-breakpoint
-- 4. Entries: party, pay mode, and the primary proof row.
UPDATE "transactions" SET "party_name" = CASE WHEN "direction" = 'inflow' THEN "payer_name" ELSE "payee_name" END
WHERE "party_name" IS NULL;--> statement-breakpointUPDATE "transactions" SET "pay_mode" = 'upi' WHERE "pay_mode" = 'unknown' AND "provider" IN ('gpay','phonepe','paytm','bhim');--> statement-breakpointINSERT INTO "entry_proofs" ("firm_id","transaction_id","capture_id","kind","is_primary")
SELECT t."firm_id", t."id", t."capture_id", 'screenshot', true FROM "transactions" t
WHERE t."capture_id" IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpointUPDATE "transactions" t SET "account_id" = l."bank_account_id", "account_source" = 'bank_match'
FROM "bank_lines" l WHERE l."id" = t."bank_line_id" AND t."account_id" IS NULL AND l."bank_account_id" IS NOT NULL;--> statement-breakpoint
-- ================================================================ triggers (protect data inside the database)
-- Every new client gets its Cash account, whatever code path creates it.
CREATE OR REPLACE FUNCTION ll_client_cash_account() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  INSERT INTO bank_accounts (firm_id, client_id, kind, bank_name) VALUES (NEW.firm_id, NEW.id, 'cash', 'Cash')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $fn$;--> statement-breakpointDROP TRIGGER IF EXISTS clients_cash_account ON "clients";--> statement-breakpointCREATE TRIGGER clients_cash_account AFTER INSERT ON "clients" FOR EACH ROW EXECUTE FUNCTION ll_client_cash_account();--> statement-breakpoint
-- bank_lines.bank_account_id defaults to its statement's account.
CREATE OR REPLACE FUNCTION ll_bank_line_account() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.bank_account_id IS NULL THEN
    SELECT bank_account_id INTO NEW.bank_account_id FROM bank_statements WHERE id = NEW.statement_id;
  END IF;
  RETURN NEW;
END $fn$;--> statement-breakpointDROP TRIGGER IF EXISTS bank_lines_account ON "bank_lines";--> statement-breakpointCREATE TRIGGER bank_lines_account BEFORE INSERT ON "bank_lines" FOR EACH ROW EXECUTE FUNCTION ll_bank_line_account();--> statement-breakpoint
-- An entry's account and a proof must belong to the same firm + client (cross-tenant links are impossible).
CREATE OR REPLACE FUNCTION ll_txn_account_same_client() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.account_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM bank_accounts a WHERE a.id = NEW.account_id AND a.firm_id = NEW.firm_id
      AND (NEW.client_id IS NULL OR a.client_id = NEW.client_id)) THEN
    RAISE EXCEPTION 'account % does not belong to this client', NEW.account_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $fn$;--> statement-breakpointDROP TRIGGER IF EXISTS transactions_account_same_client ON "transactions";--> statement-breakpointCREATE TRIGGER transactions_account_same_client BEFORE INSERT OR UPDATE OF account_id, client_id ON "transactions"
  FOR EACH ROW EXECUTE FUNCTION ll_txn_account_same_client();--> statement-breakpoint
CREATE OR REPLACE FUNCTION ll_entry_proof_same_firm() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM transactions t WHERE t.id = NEW.transaction_id AND t.firm_id = NEW.firm_id)
     OR NOT EXISTS (SELECT 1 FROM captures c WHERE c.id = NEW.capture_id AND c.firm_id = NEW.firm_id) THEN
    RAISE EXCEPTION 'proof and entry must belong to the same firm' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $fn$;--> statement-breakpointDROP TRIGGER IF EXISTS entry_proofs_same_firm ON "entry_proofs";--> statement-breakpointCREATE TRIGGER entry_proofs_same_firm BEFORE INSERT OR UPDATE ON "entry_proofs"
  FOR EACH ROW EXECUTE FUNCTION ll_entry_proof_same_firm();--> statement-breakpoint
ALTER TABLE "bank_lines" ALTER COLUMN "line_hash" SET NOT NULL;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bank_lines_account_hash_uq" ON "bank_lines" USING btree ("firm_id","bank_account_id","line_hash");
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_amounts_nonneg" CHECK ("bank_lines"."debit_paise" >= 0 and "bank_lines"."credit_paise" >= 0); EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_one_side" CHECK (not ("bank_lines"."debit_paise" > 0 and "bank_lines"."credit_paise" > 0)); EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transactions" ADD CONSTRAINT "txn_amount_nonneg" CHECK ("transactions"."amount_paise" is null or "transactions"."amount_paise" >= 0); EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transactions" ADD CONSTRAINT "txn_card_last4_digits" CHECK ("transactions"."card_last4" is null or "transactions"."card_last4" ~ '^[0-9]{4}$'); EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transactions" ADD CONSTRAINT "txn_capture_unless_manual" CHECK ("transactions"."capture_id" is not null or "transactions"."source" = 'manual'); EXCEPTION WHEN duplicate_object OR duplicate_table THEN null; END $$;
