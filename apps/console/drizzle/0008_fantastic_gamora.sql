CREATE TABLE "security_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"installation_id" text NOT NULL,
	"purpose" text NOT NULL,
	"envelope" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rotated_at" timestamp with time zone,
	CONSTRAINT "security_credential_purpose" UNIQUE("installation_id","purpose"),
	CONSTRAINT "security_credential_capability" CHECK ("security_credentials"."purpose" IN ('decision_reader','watcher','traefik_bouncer'))
);
--> statement-breakpoint
CREATE TABLE "security_installations" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"ownership" text DEFAULT 'external_read_only' NOT NULL,
	"container_id" text,
	"engine_version" text,
	"desired" boolean DEFAULT false NOT NULL,
	"observed" jsonb,
	"last_observed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "security_installations_server_id_unique" UNIQUE("server_id"),
	CONSTRAINT "security_installation_server" UNIQUE("id","server_id"),
	CONSTRAINT "security_installation_ownership" CHECK ("security_installations"."ownership" IN ('managed','external_read_only')),
	CONSTRAINT "security_external_read_only" CHECK ("security_installations"."ownership" = 'managed' OR "security_installations"."desired" = false)
);
--> statement-breakpoint
CREATE TABLE "security_policies" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"name" text NOT NULL,
	"configuration" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "security_policy_server" UNIQUE("id","server_id"),
	CONSTRAINT "security_policy_name" UNIQUE("server_id","name"),
	CONSTRAINT "security_policy_revision" CHECK ("security_policies"."revision" > 0)
);
--> statement-breakpoint
ALTER TABLE "security_credentials" ADD CONSTRAINT "security_credentials_installation_id_security_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."security_installations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_installations" ADD CONSTRAINT "security_installations_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_policies" ADD CONSTRAINT "security_policies_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_policies" ADD CONSTRAINT "security_policies_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;