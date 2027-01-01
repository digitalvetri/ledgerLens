ALTER TYPE "public"."entry_source" ADD VALUE 'kanakku';--> statement-breakpoint
CREATE TABLE "kanakku_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"business_id" text NOT NULL,
	"business_name" text NOT NULL,
	"business_gstin" text,
	"key_enc" text,
	"status" text NOT NULL,
	"from_date" text NOT NULL,
	"cursor" text,
	"whatsapp_connected" boolean DEFAULT false NOT NULL,
	"setup_done_at" timestamp with time zone,
	"last_fetched_at" timestamp with time zone,
	"last_error" text,
	"retry_at" timestamp with time zone,
	"fails" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kanakku_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"business_id" text NOT NULL,
	"record_type" text NOT NULL,
	"record_id" text NOT NULL,
	"hash" text NOT NULL,
	"transaction_id" uuid,
	"capture_id" uuid,
	"state" text NOT NULL,
	"data" jsonb NOT NULL,
	"question" jsonb,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "transactions" DROP CONSTRAINT "txn_capture_unless_manual";--> statement-breakpoint
ALTER TABLE "kanakku_connections" ADD CONSTRAINT "kanakku_connections_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kanakku_connections" ADD CONSTRAINT "kanakku_connections_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kanakku_records" ADD CONSTRAINT "kanakku_records_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kanakku_records" ADD CONSTRAINT "kanakku_records_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kanakku_records" ADD CONSTRAINT "kanakku_records_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kanakku_records" ADD CONSTRAINT "kanakku_records_capture_id_captures_id_fk" FOREIGN KEY ("capture_id") REFERENCES "public"."captures"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kanakku_connections_client_uq" ON "kanakku_connections" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "kanakku_connections_firm_idx" ON "kanakku_connections" USING btree ("firm_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kanakku_records_uq" ON "kanakku_records" USING btree ("client_id","business_id","record_type","record_id");--> statement-breakpoint
CREATE INDEX "kanakku_records_firm_idx" ON "kanakku_records" USING btree ("firm_id");--> statement-breakpoint
CREATE INDEX "kanakku_records_txn_idx" ON "kanakku_records" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "kanakku_records_capture_idx" ON "kanakku_records" USING btree ("capture_id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "txn_capture_unless_manual" CHECK ("transactions"."capture_id" is not null or "transactions"."document_id" is not null or "transactions"."source"::text in ('manual', 'statement', 'kanakku'));--> statement-breakpoint
-- An invoice, credit note or bill read from Kanakku has the same identity as one from a photo, so the same invoice is
-- never in twice. A Kanakku payment only names the invoice it pays (no bill_kind): it gets no key, or two equal instalments would clash.
CREATE OR REPLACE FUNCTION txn_invoice_key(p_source text, p_kind text, p_gstin text, p_party text, p_bill_no text, p_amount bigint, p_at timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN NOT (p_source = 'bill' OR (p_source = 'kanakku' AND p_kind IS NOT NULL)) OR p_amount IS NULL OR p_at IS NULL
      OR nullif(regexp_replace(regexp_replace(upper(coalesce(p_bill_no, '')), '[^A-Z0-9]', '', 'g'), '^0+', ''), '') IS NULL
    THEN NULL
    ELSE concat_ws('|',
      coalesce(p_kind, 'expense'),
      coalesce(nullif(upper(trim(coalesce(p_gstin, ''))), ''), regexp_replace(upper(coalesce(p_party, '')), '[^A-Z0-9]', '', 'g')),
      regexp_replace(regexp_replace(upper(p_bill_no), '[^A-Z0-9]', '', 'g'), '^0+', ''),
      p_amount::text,
      extract(year from (p_at AT TIME ZONE 'Asia/Kolkata') - interval '3 months')::int::text)
  END
$$;
