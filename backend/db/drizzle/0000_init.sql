CREATE TYPE "public"."capture_status" AS ENUM('received', 'queued', 'processing', 'extracted', 'not_payment', 'quota_hold', 'failed');--> statement-breakpoint
CREATE TYPE "public"."txn_direction" AS ENUM('outflow', 'inflow', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."export_kind" AS ENUM('xlsx', 'csv', 'zip');--> statement-breakpoint
CREATE TYPE "public"."export_scope" AS ENUM('group', 'client', 'all_groups');--> statement-breakpoint
CREATE TYPE "public"."export_status" AS ENUM('queued', 'building', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."firm_status" AS ENUM('active', 'past_due', 'suspended', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."schedule_frequency" AS ENUM('monthly', 'weekly', 'daily');--> statement-breakpoint
CREATE TYPE "public"."match_state" AS ENUM('unmatched', 'matched', 'ignored');--> statement-breakpoint
CREATE TYPE "public"."membership_status" AS ENUM('active', 'invited', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."plan_code" AS ENUM('trial', 'starter', 'pro', 'firm');--> statement-breakpoint
CREATE TYPE "public"."upi_provider" AS ENUM('gpay', 'phonepe', 'paytm', 'bhim', 'bank_app', 'other');--> statement-breakpoint
CREATE TYPE "public"."recon_state" AS ENUM('unreconciled', 'matched', 'unmatched', 'manually_matched');--> statement-breakpoint
CREATE TYPE "public"."review_state" AS ENUM('auto_approved', 'needs_review', 'approved', 'rejected', 'duplicate');--> statement-breakpoint
CREATE TYPE "public"."member_role" AS ENUM('owner', 'admin', 'staff', 'viewer');--> statement-breakpoint
CREATE TYPE "public"."txn_status" AS ENUM('success', 'failed', 'pending', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."wa_status" AS ENUM('pending_qr', 'connected', 'disconnected', 'banned');--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid,
	"actor_user_id" text,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bank_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"statement_id" uuid NOT NULL,
	"posted_at" timestamp with time zone NOT NULL,
	"narration" text NOT NULL,
	"ref_no" text,
	"extracted_utr" char(12),
	"debit_paise" bigint DEFAULT 0 NOT NULL,
	"credit_paise" bigint DEFAULT 0 NOT NULL,
	"balance_paise" bigint,
	"match_state" "match_state" DEFAULT 'unmatched' NOT NULL,
	"transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bank_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"bank_name" text NOT NULL,
	"header_fingerprint" text NOT NULL,
	"column_map" jsonb NOT NULL,
	"date_format" text NOT NULL,
	"header_row" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bank_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"bank_name" text NOT NULL,
	"account_masked" text,
	"period_start" timestamp with time zone,
	"period_end" timestamp with time zone,
	"file_key" text NOT NULL,
	"mapping_id" uuid,
	"row_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'uploaded' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "captures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"client_id" uuid,
	"client_group_id" uuid NOT NULL,
	"wa_message_id" text NOT NULL,
	"sender_jid" text,
	"sender_phone" text,
	"sender_name" text,
	"resubmission_of" uuid,
	"quoted_message_id" text,
	"message_ts" timestamp with time zone NOT NULL,
	"caption" text,
	"image_key" text,
	"original_key" text,
	"image_sha256" text,
	"image_phash" text,
	"mime" text,
	"bytes" integer,
	"status" "capture_status" DEFAULT 'received' NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"image_deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "client_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"client_id" uuid,
	"wa_connection_id" uuid NOT NULL,
	"group_jid" text NOT NULL,
	"group_name" text NOT NULL,
	"capture_enabled" boolean DEFAULT true NOT NULL,
	"joined_at" timestamp with time zone,
	"bot_is_admin" boolean DEFAULT false NOT NULL,
	"invite_code" text,
	"invite_fetched_at" timestamp with time zone,
	"short_id" char(4) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text,
	"gstin" text,
	"notes" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "export_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"frequency" "schedule_frequency" NOT NULL,
	"day_of_month" integer,
	"weekday" integer,
	"scope" "export_scope" DEFAULT 'all_groups' NOT NULL,
	"client_group_ids" uuid[],
	"email_to" text[] NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_run_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"scope" "export_scope" NOT NULL,
	"client_group_id" uuid,
	"client_id" uuid,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"kind" "export_kind" NOT NULL,
	"status" "export_status" DEFAULT 'queued' NOT NULL,
	"file_key" text,
	"file_name" text,
	"file_count" integer DEFAULT 0 NOT NULL,
	"progress_done" integer DEFAULT 0 NOT NULL,
	"progress_total" integer DEFAULT 0 NOT NULL,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"requested_by" text,
	"schedule_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feature_flags" (
	"key" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "firms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"gstin" text,
	"plan_id" uuid,
	"trial_ends_at" timestamp with time zone,
	"past_due_since" timestamp with time zone,
	"status" "firm_status" DEFAULT 'active' NOT NULL,
	"settings" jsonb DEFAULT '{"auto_approve_threshold":0.9,"retention_months":24,"timezone":"Asia/Kolkata","react_on_capture":false,"max_amount_paise":100000000,"include_group_link_in_exports":false,"enforce_2fa":false,"ask_presets":["Cropped — please resend the full screenshot.","UTR not visible — please resend showing the UTR / UPI Ref No.","Payment shows pending/failed — please confirm the status.","Duplicate — this payment was already received."]}'::jsonb NOT NULL,
	"monthly_volume" text,
	"onboarded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "firms_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"user_id" text,
	"role" "member_role" NOT NULL,
	"invited_by" text,
	"invite_email" text,
	"invite_token_hash" text,
	"invite_expires_at" timestamp with time zone,
	"status" "membership_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" "plan_code" NOT NULL,
	"name" text NOT NULL,
	"price_paise_monthly" bigint NOT NULL,
	"screenshot_quota" integer NOT NULL,
	"member_limit" integer NOT NULL,
	"client_limit" integer,
	"wa_connection_limit" integer NOT NULL,
	"features" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"razorpay_plan_id" text,
	"razorpay_plan_id_annual" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plans_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"active_firm_id" uuid,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"razorpay_subscription_id" text,
	"billing_cycle" text DEFAULT 'monthly' NOT NULL,
	"status" text NOT NULL,
	"current_period_start" timestamp with time zone,
	"current_period_end" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_razorpay_subscription_id_unique" UNIQUE("razorpay_subscription_id")
);
--> statement-breakpoint
CREATE TABLE "transaction_edits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"user_id" text,
	"field" text NOT NULL,
	"old_value" text,
	"new_value" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"client_id" uuid,
	"client_group_id" uuid,
	"capture_id" uuid NOT NULL,
	"short_id" char(8) NOT NULL,
	"amount_paise" bigint,
	"currency" text DEFAULT 'INR' NOT NULL,
	"txn_at" timestamp with time zone,
	"utr" char(12),
	"upi_txn_id" text,
	"provider" "upi_provider" DEFAULT 'other' NOT NULL,
	"txn_status" "txn_status" DEFAULT 'unknown' NOT NULL,
	"payer_name" text,
	"payer_vpa" text,
	"payer_account_masked" text,
	"payer_bank" text,
	"payee_name" text,
	"payee_vpa" text,
	"payee_account_masked" text,
	"payee_bank" text,
	"remarks" text,
	"category" text,
	"direction" "txn_direction" DEFAULT 'unknown' NOT NULL,
	"field_confidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"overall_confidence" numeric(4, 3),
	"validation_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"model_used" text,
	"extraction_raw" jsonb,
	"review_state" "review_state" NOT NULL,
	"duplicate_of" uuid,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"recon_state" "recon_state" DEFAULT 'unreconciled' NOT NULL,
	"bank_line_id" uuid,
	"recon_note" text,
	"recon_confidence" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transactions_capture_id_unique" UNIQUE("capture_id")
);
--> statement-breakpoint
CREATE TABLE "two_factor" (
	"id" text PRIMARY KEY NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_counters" (
	"firm_id" uuid NOT NULL,
	"period" char(7) NOT NULL,
	"captures_processed" integer DEFAULT 0 NOT NULL,
	"ai_calls_haiku" integer DEFAULT 0 NOT NULL,
	"ai_calls_sonnet" integer DEFAULT 0 NOT NULL,
	"ai_cost_micro_usd" bigint DEFAULT 0 NOT NULL,
	"warned_80_at" timestamp with time zone,
	"warned_100_at" timestamp with time zone,
	CONSTRAINT "usage_counters_firm_id_period_pk" PRIMARY KEY("firm_id","period")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"phone" text,
	"two_factor_enabled" boolean DEFAULT false,
	"theme" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wa_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"evolution_instance" text NOT NULL,
	"phone_number" text,
	"display_name" text,
	"status" "wa_status" DEFAULT 'pending_qr' NOT NULL,
	"webhook_secret" text NOT NULL,
	"last_qr" text,
	"last_seen_at" timestamp with time zone,
	"disconnected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wa_connections_evolution_instance_unique" UNIQUE("evolution_instance")
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_statement_id_bank_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."bank_statements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_mappings" ADD CONSTRAINT "bank_mappings_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_mapping_id_bank_mappings_id_fk" FOREIGN KEY ("mapping_id") REFERENCES "public"."bank_mappings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "captures" ADD CONSTRAINT "captures_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "captures" ADD CONSTRAINT "captures_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "captures" ADD CONSTRAINT "captures_client_group_id_client_groups_id_fk" FOREIGN KEY ("client_group_id") REFERENCES "public"."client_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_groups" ADD CONSTRAINT "client_groups_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_groups" ADD CONSTRAINT "client_groups_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_groups" ADD CONSTRAINT "client_groups_wa_connection_id_wa_connections_id_fk" FOREIGN KEY ("wa_connection_id") REFERENCES "public"."wa_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_schedules" ADD CONSTRAINT "export_schedules_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_client_group_id_client_groups_id_fk" FOREIGN KEY ("client_group_id") REFERENCES "public"."client_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_schedule_id_export_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."export_schedules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "firms" ADD CONSTRAINT "firms_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_edits" ADD CONSTRAINT "transaction_edits_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_edits" ADD CONSTRAINT "transaction_edits_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_client_group_id_client_groups_id_fk" FOREIGN KEY ("client_group_id") REFERENCES "public"."client_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_capture_id_captures_id_fk" FOREIGN KEY ("capture_id") REFERENCES "public"."captures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "two_factor" ADD CONSTRAINT "two_factor_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_connections" ADD CONSTRAINT "wa_connections_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_firm_created_idx" ON "audit_log" USING btree ("firm_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_entity_idx" ON "audit_log" USING btree ("entity","entity_id");--> statement-breakpoint
CREATE INDEX "bank_lines_firm_utr_idx" ON "bank_lines" USING btree ("firm_id","extracted_utr");--> statement-breakpoint
CREATE INDEX "bank_lines_stmt_idx" ON "bank_lines" USING btree ("statement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "captures_msg_group_uq" ON "captures" USING btree ("wa_message_id","client_group_id");--> statement-breakpoint
CREATE INDEX "captures_firm_sha_idx" ON "captures" USING btree ("firm_id","image_sha256");--> statement-breakpoint
CREATE INDEX "captures_firm_status_idx" ON "captures" USING btree ("firm_id","status");--> statement-breakpoint
CREATE INDEX "captures_firm_created_idx" ON "captures" USING btree ("firm_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "client_groups_conn_jid_uq" ON "client_groups" USING btree ("wa_connection_id","group_jid");--> statement-breakpoint
CREATE INDEX "client_groups_firm_jid_idx" ON "client_groups" USING btree ("firm_id","group_jid");--> statement-breakpoint
CREATE INDEX "clients_firm_idx" ON "clients" USING btree ("firm_id");--> statement-breakpoint
CREATE INDEX "exports_firm_created_idx" ON "exports" USING btree ("firm_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_firm_user_uq" ON "memberships" USING btree ("firm_id","user_id");--> statement-breakpoint
CREATE INDEX "memberships_user_idx" ON "memberships" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_invite_token_uq" ON "memberships" USING btree ("invite_token_hash");--> statement-breakpoint
CREATE INDEX "txn_edits_txn_idx" ON "transaction_edits" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "txn_firm_client_at_idx" ON "transactions" USING btree ("firm_id","client_id","txn_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "txn_firm_group_at_idx" ON "transactions" USING btree ("firm_id","client_group_id","txn_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "txn_needs_review_idx" ON "transactions" USING btree ("firm_id","review_state") WHERE "transactions"."review_state" = 'needs_review';--> statement-breakpoint
CREATE UNIQUE INDEX "txn_firm_utr_uq" ON "transactions" USING btree ("firm_id","utr") WHERE "transactions"."utr" is not null and "transactions"."review_state" not in ('duplicate', 'rejected');--> statement-breakpoint
CREATE UNIQUE INDEX "txn_firm_short_uq" ON "transactions" USING btree ("firm_id","short_id");