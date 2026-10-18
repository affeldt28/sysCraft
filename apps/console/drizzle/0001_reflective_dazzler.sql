CREATE TABLE "docker_resources" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"server_identity" text NOT NULL,
	"project_id" text NOT NULL,
	"kind" text NOT NULL,
	"docker_id" text,
	"name" text NOT NULL,
	"digest" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "infrastructure_operations" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text NOT NULL,
	"server_id" text NOT NULL,
	"requested_by" text NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"safe_message" text,
	"manual_intervention" boolean DEFAULT false NOT NULL,
	"idempotency_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"payload" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_owner" text,
	"lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "infrastructure_operations_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
ALTER TABLE "docker_resources" ADD CONSTRAINT "docker_resources_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "infrastructure_operations" ADD CONSTRAINT "infrastructure_operations_resource_id_docker_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."docker_resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "infrastructure_operations" ADD CONSTRAINT "infrastructure_operations_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "infrastructure_operations" ADD CONSTRAINT "infrastructure_operations_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operations_queue" ON "infrastructure_operations" USING btree ("status","lease_until");--> statement-breakpoint
CREATE INDEX "operations_resource" ON "infrastructure_operations" USING btree ("resource_id");