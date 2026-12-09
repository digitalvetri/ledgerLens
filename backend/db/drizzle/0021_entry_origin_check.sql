-- An entry comes from a WhatsApp capture, a client document, a bank statement line, or a person (by hand).
ALTER TABLE "transactions" DROP CONSTRAINT IF EXISTS "txn_capture_unless_manual";--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "txn_capture_unless_manual" CHECK ("capture_id" is not null or "document_id" is not null or "source"::text in ('manual', 'statement'));
