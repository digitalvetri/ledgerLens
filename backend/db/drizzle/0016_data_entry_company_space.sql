-- AuditOS Books keeps its own companies, apart from the old Data entry. Existing companies stay in Data entry.
ALTER TABLE "de_companies" ADD COLUMN IF NOT EXISTS "space" text DEFAULT 'data_entry' NOT NULL;--> statement-breakpoint
DROP INDEX IF EXISTS "de_companies_firm_name_uq";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "de_companies_firm_name_uq" ON "de_companies" USING btree ("firm_id","space","name");
