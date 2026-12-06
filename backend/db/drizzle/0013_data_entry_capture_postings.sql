-- Screenshots → Data entry: which read capture became which voucher (or was skipped), per Data entry company.
CREATE TABLE IF NOT EXISTS "de_capture_postings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"status" text NOT NULL,
	"voucher_id" uuid,
	"counterparty" text,
	"ledger_id" uuid,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "de_capture_postings_status_check" CHECK ("status" in ('posted', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "de_capture_postings" ADD CONSTRAINT "de_capture_postings_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_capture_postings" ADD CONSTRAINT "de_capture_postings_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_capture_postings" ADD CONSTRAINT "de_capture_postings_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_capture_postings" ADD CONSTRAINT "de_capture_postings_voucher_id_de_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."de_vouchers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_capture_postings" ADD CONSTRAINT "de_capture_postings_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_capture_postings_company_txn_uq" ON "de_capture_postings" USING btree ("company_id","transaction_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_capture_postings_company_counterparty_idx" ON "de_capture_postings" USING btree ("company_id","counterparty");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "de_capture_postings_voucher_idx" ON "de_capture_postings" USING btree ("voucher_id");
