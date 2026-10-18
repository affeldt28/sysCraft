CREATE TABLE "hosting_infrastructure" (
	"server_id" text PRIMARY KEY NOT NULL,
	"encrypted_secrets" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "website_components" (
	"id" text PRIMARY KEY NOT NULL,
	"website_id" text NOT NULL,
	"role" text NOT NULL,
	"kind" text NOT NULL,
	"docker_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"retained" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "website_domains" (
	"hostname" text PRIMARY KEY NOT NULL,
	"website_id" text NOT NULL,
	"primary" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "websites" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"type" text DEFAULT 'wordpress' NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"primary_domain" text NOT NULL,
	"server_id" text NOT NULL,
	"runtime" jsonb NOT NULL,
	"desired_state" text DEFAULT 'running' NOT NULL,
	"observed_state" text DEFAULT 'provisioning' NOT NULL,
	"provisioning_status" text DEFAULT 'Pending' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_deployment_at" timestamp with time zone,
	"observation" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"encrypted_secrets" text NOT NULL,
	"creation_key" text NOT NULL,
	"creation_fingerprint" text NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "websites_creation_key_unique" UNIQUE("creation_key")
);
--> statement-breakpoint
ALTER TABLE "hosting_infrastructure" ADD CONSTRAINT "hosting_infrastructure_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "website_components" ADD CONSTRAINT "website_components_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "website_domains" ADD CONSTRAINT "website_domains_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_id_docker_resources_id_fk" FOREIGN KEY ("id") REFERENCES "public"."docker_resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;