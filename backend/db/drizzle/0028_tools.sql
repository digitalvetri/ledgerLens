CREATE TABLE "tool_document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"storage_path" text NOT NULL,
	"file_size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tool_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"kind" text DEFAULT 'output' NOT NULL,
	"original_filename" text NOT NULL,
	"stored_filename" text NOT NULL,
	"mime_type" text NOT NULL,
	"file_size" integer NOT NULL,
	"storage_path" text NOT NULL,
	"source_tool" text,
	"parent_document_id" uuid,
	"status" text DEFAULT 'completed' NOT NULL,
	"error_message" text,
	"meta" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "tool_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"tool_id" text NOT NULL,
	"user_id" text NOT NULL,
	"input_document_id" uuid,
	"output_document_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"meta" jsonb,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tool_document_versions" ADD CONSTRAINT "tool_document_versions_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_document_versions" ADD CONSTRAINT "tool_document_versions_document_id_tool_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."tool_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_documents" ADD CONSTRAINT "tool_documents_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_documents" ADD CONSTRAINT "tool_documents_parent_document_id_tool_documents_id_fk" FOREIGN KEY ("parent_document_id") REFERENCES "public"."tool_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_jobs" ADD CONSTRAINT "tool_jobs_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_jobs" ADD CONSTRAINT "tool_jobs_input_document_id_tool_documents_id_fk" FOREIGN KEY ("input_document_id") REFERENCES "public"."tool_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_jobs" ADD CONSTRAINT "tool_jobs_output_document_id_tool_documents_id_fk" FOREIGN KEY ("output_document_id") REFERENCES "public"."tool_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tool_document_versions_doc_version_uq" ON "tool_document_versions" USING btree ("document_id","version");--> statement-breakpoint
CREATE INDEX "tool_documents_firm_user_idx" ON "tool_documents" USING btree ("firm_id","user_id");--> statement-breakpoint
CREATE INDEX "tool_documents_source_tool_idx" ON "tool_documents" USING btree ("source_tool");--> statement-breakpoint
CREATE INDEX "tool_documents_status_idx" ON "tool_documents" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tool_documents_created_idx" ON "tool_documents" USING btree ("firm_id","created_at");--> statement-breakpoint
CREATE INDEX "tool_jobs_firm_user_idx" ON "tool_jobs" USING btree ("firm_id","user_id");--> statement-breakpoint
CREATE INDEX "tool_jobs_tool_idx" ON "tool_jobs" USING btree ("tool_id");--> statement-breakpoint
CREATE INDEX "tool_jobs_status_idx" ON "tool_jobs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tool_jobs_created_idx" ON "tool_jobs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "tool_jobs_output_idx" ON "tool_jobs" USING btree ("output_document_id");--> statement-breakpoint
CREATE INDEX "tool_jobs_input_idx" ON "tool_jobs" USING btree ("input_document_id");