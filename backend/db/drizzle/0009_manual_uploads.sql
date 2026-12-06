-- 0009: photos / bills uploaded by hand in the app have no WhatsApp group (idempotent, deletes no data).
ALTER TABLE "captures" ALTER COLUMN "client_group_id" DROP NOT NULL;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "captures" ADD CONSTRAINT "captures_group_or_client" CHECK ("captures"."client_group_id" is not null or "captures"."client_id" is not null); EXCEPTION WHEN duplicate_object THEN null; END $$;
