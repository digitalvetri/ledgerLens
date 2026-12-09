-- 0008: one client may hold the same last 4 digits at two different banks (idempotent, deletes no data).
CREATE UNIQUE INDEX IF NOT EXISTS "bank_accounts_client_bank_last4_uq" ON "bank_accounts" USING btree ("firm_id","client_id",lower("bank_name"),"last4") WHERE "bank_accounts"."last4" is not null;--> statement-breakpoint
DROP INDEX IF EXISTS "bank_accounts_client_last4_uq";
