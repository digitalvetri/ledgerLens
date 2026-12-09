CREATE TABLE "wd_docs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"doc_code" text NOT NULL,
	"doc_type" text NOT NULL,
	"title" text NOT NULL,
	"client_id" uuid,
	"lead_id" text,
	"doc_date" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"field_values" jsonb,
	"block_config" jsonb,
	"layout_config" jsonb,
	"prepared_by_id" text,
	"finalised_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wd_engagement_fee_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"letter_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"service" text NOT NULL,
	"description" text,
	"frequency" text,
	"amount_paise" bigint DEFAULT 0 NOT NULL,
	"billing_basis" text,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "wd_engagement_letters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"letter_code" text NOT NULL,
	"lead_id" text,
	"client_id" uuid,
	"subject" text NOT NULL,
	"letter_date" text NOT NULL,
	"effective_from" text,
	"effective_until" text,
	"financial_year" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"recipient_snapshot" jsonb,
	"template_id" text DEFAULT 'jns-accounting' NOT NULL,
	"block_config" jsonb,
	"layout_config" jsonb,
	"signatory_name" text,
	"signatory_designation" text,
	"client_signatory_name" text,
	"client_signatory_designation" text,
	"prepared_by_id" text,
	"service_scopes" jsonb,
	"sent_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wd_quotation_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"quotation_id" uuid NOT NULL,
	"service_id" text,
	"description" text NOT NULL,
	"quantity_centi" integer DEFAULT 100 NOT NULL,
	"unit_rate_paise" bigint DEFAULT 0 NOT NULL,
	"discount_percent" integer DEFAULT 0 NOT NULL,
	"gst_rate_percent" integer DEFAULT 18 NOT NULL,
	"frequency" text,
	"category" text,
	"detail" text,
	"sac_code" text,
	"amount_paise" bigint DEFAULT 0 NOT NULL,
	"tax_paise" bigint DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wd_quotation_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"configuration" jsonb,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wd_quotation_work_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wd_quotation_work_sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"quotation_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wd_quotations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"quotation_code" text NOT NULL,
	"lead_id" text,
	"client_id" uuid,
	"subject" text NOT NULL,
	"quote_date" text NOT NULL,
	"valid_until" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"place_of_supply" text,
	"is_inter_state" boolean DEFAULT false NOT NULL,
	"gst_applicable" boolean DEFAULT true NOT NULL,
	"subtotal_paise" bigint DEFAULT 0 NOT NULL,
	"discount_paise" bigint DEFAULT 0 NOT NULL,
	"taxable_paise" bigint DEFAULT 0 NOT NULL,
	"cgst_paise" bigint DEFAULT 0 NOT NULL,
	"sgst_paise" bigint DEFAULT 0 NOT NULL,
	"igst_paise" bigint DEFAULT 0 NOT NULL,
	"total_paise" bigint DEFAULT 0 NOT NULL,
	"notes" text,
	"terms" text,
	"template_id" text DEFAULT 'gst-line-item' NOT NULL,
	"introduction" text,
	"closing_text" text,
	"prepared_by_name" text,
	"prepared_by_designation" text,
	"layout_config" jsonb,
	"block_config" jsonb,
	"client_snapshot" jsonb,
	"prepared_by_id" text,
	"sent_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"rejected_at" timestamp with time zone,
	"rejection_reason" text,
	"converted_task_id" text,
	"converted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wd_service_master_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"master_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"content" text NOT NULL,
	"default_selected" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wd_service_masters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"code" text NOT NULL,
	"category" text NOT NULL,
	"name" text NOT NULL,
	"billing_frequency" text DEFAULT 'Monthly' NOT NULL,
	"service_code" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "wd_docs" ADD CONSTRAINT "wd_docs_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_docs" ADD CONSTRAINT "wd_docs_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_engagement_fee_items" ADD CONSTRAINT "wd_engagement_fee_items_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_engagement_fee_items" ADD CONSTRAINT "wd_engagement_fee_items_letter_id_wd_engagement_letters_id_fk" FOREIGN KEY ("letter_id") REFERENCES "public"."wd_engagement_letters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_engagement_letters" ADD CONSTRAINT "wd_engagement_letters_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_engagement_letters" ADD CONSTRAINT "wd_engagement_letters_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_quotation_items" ADD CONSTRAINT "wd_quotation_items_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_quotation_items" ADD CONSTRAINT "wd_quotation_items_quotation_id_wd_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."wd_quotations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_quotation_templates" ADD CONSTRAINT "wd_quotation_templates_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_quotation_work_items" ADD CONSTRAINT "wd_quotation_work_items_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_quotation_work_items" ADD CONSTRAINT "wd_quotation_work_items_section_id_wd_quotation_work_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."wd_quotation_work_sections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_quotation_work_sections" ADD CONSTRAINT "wd_quotation_work_sections_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_quotation_work_sections" ADD CONSTRAINT "wd_quotation_work_sections_quotation_id_wd_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."wd_quotations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_quotations" ADD CONSTRAINT "wd_quotations_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_quotations" ADD CONSTRAINT "wd_quotations_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_service_master_items" ADD CONSTRAINT "wd_service_master_items_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_service_master_items" ADD CONSTRAINT "wd_service_master_items_master_id_wd_service_masters_id_fk" FOREIGN KEY ("master_id") REFERENCES "public"."wd_service_masters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wd_service_masters" ADD CONSTRAINT "wd_service_masters_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "wd_docs_code_uq" ON "wd_docs" USING btree ("firm_id","doc_code");--> statement-breakpoint
CREATE INDEX "wd_docs_type_idx" ON "wd_docs" USING btree ("firm_id","doc_type");--> statement-breakpoint
CREATE INDEX "wd_docs_client_idx" ON "wd_docs" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "wd_docs_created_idx" ON "wd_docs" USING btree ("firm_id","created_at");--> statement-breakpoint
CREATE INDEX "wd_engagement_fee_items_l_idx" ON "wd_engagement_fee_items" USING btree ("letter_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "wd_engagement_letters_code_uq" ON "wd_engagement_letters" USING btree ("firm_id","letter_code");--> statement-breakpoint
CREATE INDEX "wd_engagement_letters_client_idx" ON "wd_engagement_letters" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "wd_engagement_letters_created_idx" ON "wd_engagement_letters" USING btree ("firm_id","created_at");--> statement-breakpoint
CREATE INDEX "wd_quotation_items_q_idx" ON "wd_quotation_items" USING btree ("quotation_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "wd_quotation_templates_slug_uq" ON "wd_quotation_templates" USING btree ("firm_id","slug");--> statement-breakpoint
CREATE INDEX "wd_quotation_work_items_s_idx" ON "wd_quotation_work_items" USING btree ("section_id","sort_order");--> statement-breakpoint
CREATE INDEX "wd_quotation_work_sections_q_idx" ON "wd_quotation_work_sections" USING btree ("quotation_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "wd_quotations_code_uq" ON "wd_quotations" USING btree ("firm_id","quotation_code");--> statement-breakpoint
CREATE INDEX "wd_quotations_client_idx" ON "wd_quotations" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "wd_quotations_status_idx" ON "wd_quotations" USING btree ("firm_id","status");--> statement-breakpoint
CREATE INDEX "wd_quotations_created_idx" ON "wd_quotations" USING btree ("firm_id","created_at");--> statement-breakpoint
CREATE INDEX "wd_service_master_items_m_idx" ON "wd_service_master_items" USING btree ("master_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "wd_service_masters_code_uq" ON "wd_service_masters" USING btree ("firm_id","code");--> statement-breakpoint
CREATE INDEX "wd_service_masters_sort_idx" ON "wd_service_masters" USING btree ("firm_id","sort_order");