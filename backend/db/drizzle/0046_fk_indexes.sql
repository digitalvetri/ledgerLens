CREATE INDEX "bank_accounts_client_id_fk_idx" ON "bank_accounts" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "bank_lines_bank_account_id_fk_idx" ON "bank_lines" USING btree ("bank_account_id");--> statement-breakpoint
CREATE INDEX "bank_statements_client_id_fk_idx" ON "bank_statements" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "bank_statements_bank_account_id_fk_idx" ON "bank_statements" USING btree ("bank_account_id");--> statement-breakpoint
CREATE INDEX "captures_client_id_fk_idx" ON "captures" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "client_documents_client_id_fk_idx" ON "client_documents" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "client_groups_client_id_fk_idx" ON "client_groups" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "document_reads_client_id_fk_idx" ON "document_reads" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "transactions_client_id_fk_idx" ON "transactions" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "transactions_account_id_fk_idx" ON "transactions" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "transactions_client_group_id_fk_idx" ON "transactions" USING btree ("client_group_id");--> statement-breakpoint
CREATE INDEX "de_bank_statement_lines_bank_ledger_id_fk_idx" ON "de_bank_statement_lines" USING btree ("bank_ledger_id");--> statement-breakpoint
CREATE INDEX "de_bill_allocations_voucher_entry_id_fk_idx" ON "de_bill_allocations" USING btree ("voucher_entry_id");--> statement-breakpoint
CREATE INDEX "de_bill_allocations_ledger_id_fk_idx" ON "de_bill_allocations" USING btree ("ledger_id");--> statement-breakpoint
CREATE INDEX "de_companies_client_id_fk_idx" ON "de_companies" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "de_ledgers_opening_balance_as_of_fy_id_fk_idx" ON "de_ledgers" USING btree ("opening_balance_as_of_fy_id");--> statement-breakpoint
CREATE INDEX "de_vouchers_party_ledger_id_fk_idx" ON "de_vouchers" USING btree ("party_ledger_id");--> statement-breakpoint
CREATE INDEX "de_vouchers_voucher_type_id_fk_idx" ON "de_vouchers" USING btree ("voucher_type_id");