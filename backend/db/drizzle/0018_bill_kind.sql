-- A bill read from WhatsApp: the client's own sale, its purchase, or an expense receipt, with the GST printed on it.
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "bill_kind" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "bill_tax" jsonb;
