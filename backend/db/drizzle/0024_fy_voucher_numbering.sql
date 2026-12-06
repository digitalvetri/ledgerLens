DROP INDEX "de_vouchers_company_type_number_uq";--> statement-breakpoint
ALTER TABLE "de_financial_years" ADD COLUMN "voucher_counters" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "de_vouchers_company_type_fy_number_uq" ON "de_vouchers" USING btree ("company_id","voucher_type_id","financial_year_id","voucher_number");