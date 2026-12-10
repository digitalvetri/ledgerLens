-- Before the guard: Books statement lines already fed twice from one bank line stop the migration with the exact rows
-- (none is deleted or changed here). Read-only check first: pnpm --filter @ledgerlens/db check:guards
DO $$
DECLARE n int; sample text;
BEGIN
  SELECT count(*), string_agg(k, '; ') INTO n, sample FROM (
    SELECT company_id || ' ' || import_batch || ' → ' || string_agg(id::text, ',') AS k
    FROM de_bank_statement_lines WHERE import_batch LIKE 'bl:%' AND deleted_at IS NULL
    GROUP BY company_id, import_batch HAVING count(*) > 1 LIMIT 20) d;
  IF n > 0 THEN RAISE EXCEPTION 'de_bank_statement_lines_company_batch_uq: % bank line(s) fed twice — resolve before deploying: %', n, sample; END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "de_bank_statement_lines_company_batch_uq" ON "de_bank_statement_lines" USING btree ("company_id","import_batch") WHERE "de_bank_statement_lines"."import_batch" like 'bl:%' and "de_bank_statement_lines"."deleted_at" is null;