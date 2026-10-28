ALTER TABLE "captures" ALTER COLUMN "status" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "captures" ALTER COLUMN "status" SET DEFAULT 'received'::text;--> statement-breakpoint
UPDATE "captures" SET "status" = 'awaiting_key' WHERE "status" = 'quota_hold';--> statement-breakpoint
DROP TYPE "public"."capture_status";--> statement-breakpoint
CREATE TYPE "public"."capture_status" AS ENUM('received', 'queued', 'processing', 'extracted', 'not_payment', 'awaiting_key', 'failed');--> statement-breakpoint
ALTER TABLE "captures" ALTER COLUMN "status" SET DEFAULT 'received'::"public"."capture_status";--> statement-breakpoint
ALTER TABLE "captures" ALTER COLUMN "status" SET DATA TYPE "public"."capture_status" USING "status"::"public"."capture_status";--> statement-breakpoint
ALTER TABLE "firms" ADD COLUMN "anthropic_key_enc" text;--> statement-breakpoint
ALTER TABLE "firms" ADD COLUMN "anthropic_key_hint" text;--> statement-breakpoint
ALTER TABLE "firms" ADD COLUMN "anthropic_key_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "firms" ADD COLUMN "resend_key_enc" text;--> statement-breakpoint
ALTER TABLE "firms" ADD COLUMN "resend_key_hint" text;--> statement-breakpoint
ALTER TABLE "firms" ADD COLUMN "email_from" text;