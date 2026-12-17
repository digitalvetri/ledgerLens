ALTER TABLE "clients" ADD COLUMN "link_wa_every" integer;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "link_wa_day" integer;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "link_wa_from" date;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "link_wa_last_sent" date;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "link_wa_last_error" text;