CREATE TABLE "wd_letterheads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"firm_name" text NOT NULL,
	"tagline" text DEFAULT '' NOT NULL,
	"address_line1" text DEFAULT '' NOT NULL,
	"address_line2" text DEFAULT '' NOT NULL,
	"city" text DEFAULT '' NOT NULL,
	"state" text DEFAULT '' NOT NULL,
	"pin" text DEFAULT '' NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"website" text DEFAULT '' NOT NULL,
	"gstin" text DEFAULT '' NOT NULL,
	"pan" text DEFAULT '' NOT NULL,
	"logo" "bytea",
	"logo_mime" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
--> statement-breakpoint
ALTER TABLE "wd_engagement_letters" ALTER COLUMN "template_id" SET DEFAULT 'standard';--> statement-breakpoint
ALTER TABLE "wd_letterheads" ADD CONSTRAINT "wd_letterheads_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "wd_letterheads_firm_uq" ON "wd_letterheads" USING btree ("firm_id");--> statement-breakpoint
UPDATE "wd_quotations" SET "template_id" = 'compliance' WHERE "template_id" = 'jns-compliance';--> statement-breakpoint
UPDATE "wd_quotation_templates" SET "slug" = 'compliance' WHERE "slug" = 'jns-compliance';--> statement-breakpoint
UPDATE "wd_engagement_letters" SET "template_id" = CASE "template_id"
  WHEN 'jns-accounting' THEN 'standard'
  WHEN 'jns-compliance' THEN 'accounting-compliance'
  WHEN 'jns-epr' THEN 'epr'
  WHEN 'jns-accounting-services' THEN 'accounting-services'
  WHEN 'jns-bookkeeping' THEN 'bookkeeping'
  ELSE "template_id" END
WHERE "template_id" LIKE 'jns-%';--> statement-breakpoint
UPDATE "wd_service_masters" SET "code" = 'SVC_' || substr("code", 5) WHERE "code" LIKE 'JNS\_%';--> statement-breakpoint
UPDATE "wd_service_master_items" SET "content" = replace(replace("content", 'Inform JNS of', 'Inform us of'), 'JNS cannot', 'we cannot') WHERE "content" LIKE '%JNS%';--> statement-breakpoint
UPDATE "wd_engagement_letters" SET "service_scopes" = replace(replace(replace("service_scopes"::text, '"JNS_', '"SVC_'), 'Inform JNS of', 'Inform us of'), 'JNS cannot', 'we cannot')::jsonb WHERE "service_scopes"::text LIKE '%JNS%';--> statement-breakpoint
UPDATE "wd_quotations" SET "layout_config" = "layout_config" - 'company' WHERE "layout_config"->'company'->>'name' ILIKE 'JNS %' OR "layout_config"->'company'->>'email' ILIKE '%jnsacctax%';--> statement-breakpoint
UPDATE "wd_engagement_letters" SET "layout_config" = "layout_config" - 'company' WHERE "layout_config"->'company'->>'name' ILIKE 'JNS %' OR "layout_config"->'company'->>'email' ILIKE '%jnsacctax%';--> statement-breakpoint
UPDATE "wd_engagement_letters" SET "signatory_name" = NULL WHERE "signatory_name" = 'Nandhini .N';
