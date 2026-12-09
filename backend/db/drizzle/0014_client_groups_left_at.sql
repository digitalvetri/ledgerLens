-- A group sync marks groups the linked number is no longer in; Map groups hides them.
ALTER TABLE "client_groups" ADD COLUMN IF NOT EXISTS "left_at" timestamp with time zone;
