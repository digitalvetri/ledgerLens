CREATE TABLE "platform_secrets" (
	"key" text PRIMARY KEY NOT NULL,
	"value_enc" text NOT NULL,
	"hint" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
