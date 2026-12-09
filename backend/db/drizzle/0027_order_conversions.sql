CREATE TABLE "de_order_conversions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"order_kind" text NOT NULL,
	"order_source" text NOT NULL,
	"order_ref_id" uuid NOT NULL,
	"order_number" text,
	"invoice_voucher_id" uuid NOT NULL,
	"invoice_version" integer DEFAULT 1 NOT NULL,
	"idempotency_key" text NOT NULL,
	"lines" jsonb NOT NULL,
	"charges" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"totals" jsonb NOT NULL,
	"comparison" jsonb NOT NULL,
	"override_reason" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "de_order_conversions" ADD CONSTRAINT "de_order_conversions_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_order_conversions" ADD CONSTRAINT "de_order_conversions_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_order_conversions" ADD CONSTRAINT "de_order_conversions_invoice_voucher_id_de_vouchers_id_fk" FOREIGN KEY ("invoice_voucher_id") REFERENCES "public"."de_vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "de_order_conversions_idem_uq" ON "de_order_conversions" USING btree ("firm_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "de_order_conversions_invoice_uq" ON "de_order_conversions" USING btree ("invoice_voucher_id");--> statement-breakpoint
CREATE INDEX "de_order_conversions_order_idx" ON "de_order_conversions" USING btree ("company_id","order_source","order_ref_id");