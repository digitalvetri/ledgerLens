CREATE INDEX "client_docs_firm_sha_idx" ON "client_documents" USING btree ("firm_id","sha256");--> statement-breakpoint
CREATE INDEX "client_docs_capture_idx" ON "client_documents" USING btree ("capture_id");--> statement-breakpoint
CREATE INDEX "client_docs_statement_idx" ON "client_documents" USING btree ("statement_id");--> statement-breakpoint
CREATE INDEX "de_capture_postings_txn_idx" ON "de_capture_postings" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "de_capture_postings_ledger_idx" ON "de_capture_postings" USING btree ("ledger_id");