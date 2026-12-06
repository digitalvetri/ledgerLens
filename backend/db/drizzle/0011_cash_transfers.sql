-- 0011: Bank <-> Cash transfers, and "Paid via" keeps the cash mark in step (idempotent, deletes no data).
-- A transfer is two entries sharing transfer_id: one on a bank account, one on the Cash account, opposite directions
-- (cash withdrawn: bank out + cash in; cash deposited: cash out + bank in). Each side shows in its own book; neither
-- counts as the client's money in / money out.
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "transfer_id" uuid;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "txn_transfer_idx" ON "transactions" USING btree ("transfer_id") WHERE "transfer_id" IS NOT NULL;--> statement-breakpoint
-- Entries a person moved from Cash to a bank account kept pay_mode = 'cash', so they stayed out of bank matching.
UPDATE "transactions" t SET "pay_mode" = 'unknown'
FROM "bank_accounts" a
WHERE a."id" = t."account_id" AND a."kind" = 'bank' AND t."pay_mode" = 'cash' AND t."account_source" = 'manual';--> statement-breakpoint
-- Entries a person set to "Not known yet" kept pay_mode = 'cash', so they stayed in the Cash Book.
UPDATE "transactions" SET "pay_mode" = 'unknown'
WHERE "account_id" IS NULL AND "pay_mode" = 'cash' AND "account_source" = 'manual';
