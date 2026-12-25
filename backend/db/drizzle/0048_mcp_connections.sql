CREATE TABLE "mcp_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"key_enc" text,
	"key_hint" text,
	"tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"hidden_tools" integer DEFAULT 0 NOT NULL,
	"has_files" boolean DEFAULT false NOT NULL,
	"last_fetched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firm_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"hash" text NOT NULL,
	"document_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_items" ADD CONSTRAINT "mcp_items_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_items" ADD CONSTRAINT "mcp_items_connection_id_mcp_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mcp_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_items" ADD CONSTRAINT "mcp_items_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_items" ADD CONSTRAINT "mcp_items_document_id_client_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."client_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_connections_firm_idx" ON "mcp_connections" USING btree ("firm_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_items_uq" ON "mcp_items" USING btree ("connection_id","client_id","hash");--> statement-breakpoint
CREATE INDEX "mcp_items_client_idx" ON "mcp_items" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "mcp_items_document_idx" ON "mcp_items" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "mcp_items_firm_idx" ON "mcp_items" USING btree ("firm_id");