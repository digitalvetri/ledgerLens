-- Ledger → Books on its own: each client can turn it off; a posting can also be 'failed' (the reason is kept), and
-- remembers what the voucher was built from (fingerprint) so an edited entry is re-posted.
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "books_auto_post" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "de_capture_postings" ADD COLUMN IF NOT EXISTS "fingerprint" text;--> statement-breakpoint
ALTER TABLE "de_capture_postings" ADD COLUMN IF NOT EXISTS "error" text;--> statement-breakpoint
ALTER TABLE "de_capture_postings" ADD COLUMN IF NOT EXISTS "auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "de_capture_postings" DROP CONSTRAINT IF EXISTS "de_capture_postings_status_check";--> statement-breakpoint
ALTER TABLE "de_capture_postings" ADD CONSTRAINT "de_capture_postings_status_check" CHECK ("status" in ('posted', 'skipped', 'failed'));
