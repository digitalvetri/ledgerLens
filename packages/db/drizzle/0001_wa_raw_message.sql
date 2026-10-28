ALTER TABLE "captures" ADD COLUMN "raw_message" jsonb;--> statement-breakpoint
ALTER TABLE "wa_connections" ADD COLUMN "owner_jid" text;--> statement-breakpoint
ALTER TABLE "wa_connections" ADD COLUMN "owner_lid" text;