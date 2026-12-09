-- 0010: "Share with client" keeps the client's link so it can be copied again; the token is stored encrypted (idempotent, deletes no data).
ALTER TABLE "share_links" ADD COLUMN IF NOT EXISTS "token_enc" text;
