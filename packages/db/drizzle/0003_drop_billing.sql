-- Billing removed (one-time licence, bring-your-own API keys): drop functions that reference billing objects first.
DROP FUNCTION IF EXISTS ll_create_firm(text, text, text, plan_code, int);--> statement-breakpoint
DROP FUNCTION IF EXISTS ll_admin_update_plan(plan_code, bigint, int, int, int, int);--> statement-breakpoint
DROP FUNCTION IF EXISTS ll_admin_firm_overview(text);--> statement-breakpoint
DROP FUNCTION IF EXISTS ll_subscription_firm(text);--> statement-breakpoint
DROP FUNCTION IF EXISTS ll_claim_webhook_event(text, text);--> statement-breakpoint
ALTER TABLE "plans" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "subscriptions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhook_events" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "plans" CASCADE;--> statement-breakpoint
DROP TABLE "subscriptions" CASCADE;--> statement-breakpoint
DROP TABLE "webhook_events" CASCADE;--> statement-breakpoint
ALTER TABLE "firms" DROP CONSTRAINT IF EXISTS "firms_plan_id_plans_id_fk";
--> statement-breakpoint
ALTER TABLE "firms" DROP COLUMN "plan_id";--> statement-breakpoint
ALTER TABLE "firms" DROP COLUMN "trial_ends_at";--> statement-breakpoint
ALTER TABLE "firms" DROP COLUMN "past_due_since";--> statement-breakpoint
ALTER TABLE "usage_counters" DROP COLUMN "warned_80_at";--> statement-breakpoint
ALTER TABLE "usage_counters" DROP COLUMN "warned_100_at";--> statement-breakpoint
DROP TYPE "public"."plan_code";