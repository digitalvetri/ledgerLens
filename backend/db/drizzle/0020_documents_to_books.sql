-- Documents → Ledger → Books: entries know the document / bank line they came from.
ALTER TYPE "entry_source" ADD VALUE IF NOT EXISTS 'statement';--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "document_id" uuid REFERENCES "client_documents"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "txn_document_idx" ON "transactions" ("document_id");--> statement-breakpoint
ALTER TABLE "client_documents" ADD COLUMN IF NOT EXISTS "capture_id" uuid REFERENCES "captures"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "client_documents" ADD COLUMN IF NOT EXISTS "statement_id" uuid REFERENCES "bank_statements"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "client_documents" ADD COLUMN IF NOT EXISTS "result" jsonb;
