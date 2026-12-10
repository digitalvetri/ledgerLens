CREATE TABLE "de_opening_bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"ledger_id" uuid NOT NULL,
	"bill_ref" text NOT NULL,
	"bill_date" text,
	"due_date" text,
	"as_of" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"type" text NOT NULL,
	"source_document_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "de_opening_bills" ADD CONSTRAINT "de_opening_bills_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_opening_bills" ADD CONSTRAINT "de_opening_bills_company_id_de_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."de_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "de_opening_bills" ADD CONSTRAINT "de_opening_bills_ledger_id_de_ledgers_id_fk" FOREIGN KEY ("ledger_id") REFERENCES "public"."de_ledgers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "de_opening_bills_company_ledger_ref_uq" ON "de_opening_bills" USING btree ("company_id","ledger_id","bill_ref");--> statement-breakpoint
CREATE INDEX "de_opening_bills_company_idx" ON "de_opening_bills" USING btree ("company_id");