ALTER TABLE "transactions" ADD COLUMN "invoice_key" text;--> statement-breakpoint
-- The invoice's own identity (kept in step with sameInvoice in core/src/document-entries.ts): kind | party (GSTIN, else
-- the name in capitals without spaces or marks) | bill number (same, leading zeros dropped) | amount | financial year
-- (April–March, India time). Null unless the entry is a bill with a number, an amount and a date.
CREATE OR REPLACE FUNCTION txn_invoice_key(p_source text, p_kind text, p_gstin text, p_party text, p_bill_no text, p_amount bigint, p_at timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_source <> 'bill' OR p_amount IS NULL OR p_at IS NULL
      OR nullif(regexp_replace(regexp_replace(upper(coalesce(p_bill_no, '')), '[^A-Z0-9]', '', 'g'), '^0+', ''), '') IS NULL
    THEN NULL
    ELSE concat_ws('|',
      coalesce(p_kind, 'expense'),
      coalesce(nullif(upper(trim(coalesce(p_gstin, ''))), ''), regexp_replace(upper(coalesce(p_party, '')), '[^A-Z0-9]', '', 'g')),
      regexp_replace(regexp_replace(upper(p_bill_no), '[^A-Z0-9]', '', 'g'), '^0+', ''),
      p_amount::text,
      extract(year from (p_at AT TIME ZONE 'Asia/Kolkata') - interval '3 months')::int::text)
  END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION txn_invoice_key_set() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.invoice_key := txn_invoice_key(NEW.source::text, NEW.bill_kind, NEW.bill_tax->>'partyGstin', NEW.party_name, NEW.bill_no, NEW.amount_paise, NEW.txn_at);
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER txn_invoice_key BEFORE INSERT OR UPDATE OF source, bill_kind, bill_tax, party_name, bill_no, amount_paise, txn_at, invoice_key
  ON transactions FOR EACH ROW EXECUTE FUNCTION txn_invoice_key_set();--> statement-breakpoint
-- Fill existing bills (the trigger runs on this update).
UPDATE transactions SET invoice_key = NULL WHERE source = 'bill';--> statement-breakpoint
-- Before the guard: existing live entries that already share an invoice identity stop the migration with the exact
-- records (nothing is merged, deleted or changed — a person marks the extra one a duplicate, then deploys again).
-- Read-only check to run first: pnpm --filter @ledgerlens/db check:guards
DO $$
DECLARE n int; sample text;
BEGIN
  SELECT count(*), string_agg(k, '; ') INTO n, sample FROM (
    SELECT firm_id || '/' || client_id || ' ' || invoice_key || ' → ' || string_agg(id::text, ',') AS k
    FROM transactions WHERE invoice_key IS NOT NULL AND review_state NOT IN ('duplicate', 'rejected')
    GROUP BY firm_id, client_id, invoice_key HAVING count(*) > 1 LIMIT 20) d;
  IF n > 0 THEN RAISE EXCEPTION 'txn_invoice_uq: % invoice(s) are entered more than once — resolve before deploying: %', n, sample; END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "txn_invoice_uq" ON "transactions" USING btree ("firm_id","client_id","invoice_key") WHERE "transactions"."invoice_key" is not null and "transactions"."review_state" not in ('duplicate', 'rejected');--> statement-breakpoint
-- A bank line is one payment: at most one live payment entry carries it (an invoice it settles may carry it too).
DO $$
DECLARE n int; sample text;
BEGIN
  SELECT count(*), string_agg(k, '; ') INTO n, sample FROM (
    SELECT firm_id || ' line ' || bank_line_id || ' → ' || string_agg(id::text, ',') AS k
    FROM transactions WHERE bank_line_id IS NOT NULL AND review_state NOT IN ('rejected', 'duplicate')
      AND coalesce(bill_kind, '') NOT IN ('sale', 'purchase', 'sale_return', 'purchase_return')
    GROUP BY firm_id, bank_line_id HAVING count(*) > 1 LIMIT 20) d;
  IF n > 0 THEN RAISE EXCEPTION 'txn_bank_line_uq: % bank line(s) are held by more than one live entry — resolve before deploying: %', n, sample; END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "txn_bank_line_uq" ON "transactions" USING btree ("firm_id","bank_line_id") WHERE "transactions"."bank_line_id" is not null and "transactions"."review_state" not in ('rejected', 'duplicate') and coalesce("transactions"."bill_kind", '') not in ('sale', 'purchase', 'sale_return', 'purchase_return');
