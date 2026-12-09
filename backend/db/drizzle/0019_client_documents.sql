-- Client Documents: bulk-uploaded customer files, sorted into bookkeeping input types.
CREATE TABLE IF NOT EXISTS "client_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "firm_id" uuid NOT NULL REFERENCES "firms"("id") ON DELETE cascade,
  "client_id" uuid NOT NULL REFERENCES "clients"("id") ON DELETE cascade,
  "parent_id" uuid,
  "file_name" text NOT NULL,
  "mime" text,
  "bytes" integer DEFAULT 0 NOT NULL,
  "file_key" text NOT NULL,
  "sha256" text,
  "status" text DEFAULT 'uploaded' NOT NULL,
  "doc_type" text,
  "type_source" text,
  "confidence" real,
  "reason" text,
  "period" text,
  "party" text,
  "summary" text,
  "model_used" text,
  "uploaded_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "client_docs_status" CHECK ("status" in ('uploaded','reading','sorted','needs_check','cant_read','checked'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_docs_firm_client_idx" ON "client_documents" ("firm_id","client_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_docs_parent_idx" ON "client_documents" ("parent_id");
