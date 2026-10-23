CREATE TABLE "backup_destinations" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"name" text NOT NULL,
	"configuration" jsonb NOT NULL,
	"credential_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_destination_id_server" UNIQUE("id","server_id")
);
--> statement-breakpoint
CREATE TABLE "backup_policies" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"repository_id" text NOT NULL,
	"name" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text NOT NULL,
	"database_id" text,
	"website_id" text,
	"volume_resource_id" text,
	"cron" text NOT NULL,
	"timezone" text NOT NULL,
	"consistency" text NOT NULL,
	"retention" jsonb NOT NULL,
	"limits" jsonb NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"last_run_at" timestamp with time zone,
	"next_run_at" timestamp with time zone NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_policy_identity" UNIQUE("id","repository_id","resource_id"),
	CONSTRAINT "backup_policy_source" CHECK (("backup_policies"."resource_type"='database' AND "backup_policies"."database_id" IS NOT NULL AND "backup_policies"."resource_id"="backup_policies"."database_id" AND "backup_policies"."website_id" IS NULL AND "backup_policies"."volume_resource_id" IS NULL) OR ("backup_policies"."resource_type"='website' AND "backup_policies"."website_id" IS NOT NULL AND "backup_policies"."resource_id"="backup_policies"."website_id" AND "backup_policies"."database_id" IS NULL AND "backup_policies"."volume_resource_id" IS NULL) OR ("backup_policies"."resource_type"='volume' AND "backup_policies"."volume_resource_id" IS NOT NULL AND "backup_policies"."resource_id"="backup_policies"."volume_resource_id" AND "backup_policies"."database_id" IS NULL AND "backup_policies"."website_id" IS NULL) OR ("backup_policies"."resource_type"='configuration' AND "backup_policies"."resource_id"="backup_policies"."server_id" AND "backup_policies"."database_id" IS NULL AND "backup_policies"."website_id" IS NULL AND "backup_policies"."volume_resource_id" IS NULL)),
	CONSTRAINT "backup_policy_type" CHECK ("backup_policies"."resource_type" IN ('website','database','volume','configuration')),
	CONSTRAINT "backup_policy_consistency" CHECK ("backup_policies"."consistency" IN ('offline','best_effort'))
);
--> statement-breakpoint
CREATE TABLE "backup_repositories" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"destination_id" text NOT NULL,
	"name" text NOT NULL,
	"credential_id" text NOT NULL,
	"repository_identifier" text,
	"health" text DEFAULT 'uninitialized' NOT NULL,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_repository_id_server" UNIQUE("id","server_id"),
	CONSTRAINT "backup_repository_health" CHECK ("backup_repositories"."health" IN ('uninitialized','ready','checked','unavailable','failed'))
);
--> statement-breakpoint
CREATE TABLE "backup_restores" (
	"id" text PRIMARY KEY NOT NULL,
	"snapshot_id" text NOT NULL,
	"operation_id" text NOT NULL,
	"target_resource_id" text,
	"mode" text NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"verification" jsonb,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_restores_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "backup_restore_mode" CHECK ("backup_restores"."mode" IN ('test','new','overwrite','files'))
);
--> statement-breakpoint
CREATE TABLE "backup_retention_reviews" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"policy_id" text NOT NULL,
	"operation_id" text NOT NULL,
	"snapshot_ids" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"applied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_retention_reviews_operation_id_unique" UNIQUE("operation_id")
);
--> statement-breakpoint
CREATE TABLE "backup_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"policy_id" text NOT NULL,
	"repository_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"operation_id" text,
	"window" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"error_code" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"snapshot_id" text,
	"bytes" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_runs_operation_id_unique" UNIQUE("operation_id")
);
--> statement-breakpoint
CREATE TABLE "backup_secrets" (
	"id" text PRIMARY KEY NOT NULL,
	"subject_id" text NOT NULL,
	"purpose" text NOT NULL,
	"envelope" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_secret_purpose" CHECK ("backup_secrets"."purpose" IN ('repository','storage'))
);
--> statement-breakpoint
CREATE TABLE "backup_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"policy_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"resource_type" text NOT NULL,
	"run_id" text NOT NULL,
	"restic_id" text NOT NULL,
	"format" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb NOT NULL,
	"verification" text DEFAULT 'not_verified' NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"forgotten_at" timestamp with time zone,
	CONSTRAINT "backup_snapshots_run_id_unique" UNIQUE("run_id"),
	CONSTRAINT "backup_snapshot_verification" CHECK ("backup_snapshots"."verification" IN ('not_verified','metadata_verified','repository_checked','restore_tested','verification_failed'))
);
--> statement-breakpoint
ALTER TABLE "backup_destinations" ADD CONSTRAINT "backup_destinations_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_destinations" ADD CONSTRAINT "backup_destinations_credential_id_backup_secrets_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."backup_secrets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_database_id_managed_databases_id_fk" FOREIGN KEY ("database_id") REFERENCES "public"."managed_databases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_volume_resource_id_docker_resources_id_fk" FOREIGN KEY ("volume_resource_id") REFERENCES "public"."docker_resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_repository_id_server_id_backup_repositories_id_server_id_fk" FOREIGN KEY ("repository_id","server_id") REFERENCES "public"."backup_repositories"("id","server_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_website_id_server_id_websites_id_server_id_fk" FOREIGN KEY ("website_id","server_id") REFERENCES "public"."websites"("id","server_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_volume_resource_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("volume_resource_id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_repositories" ADD CONSTRAINT "backup_repositories_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_repositories" ADD CONSTRAINT "backup_repositories_credential_id_backup_secrets_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."backup_secrets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_repositories" ADD CONSTRAINT "backup_repositories_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_repositories" ADD CONSTRAINT "backup_repositories_destination_id_server_id_backup_destinations_id_server_id_fk" FOREIGN KEY ("destination_id","server_id") REFERENCES "public"."backup_destinations"("id","server_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_restores" ADD CONSTRAINT "backup_restores_snapshot_id_backup_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."backup_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_restores" ADD CONSTRAINT "backup_restores_operation_id_infrastructure_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."infrastructure_operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_retention_reviews" ADD CONSTRAINT "backup_retention_reviews_repository_id_backup_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."backup_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_retention_reviews" ADD CONSTRAINT "backup_retention_reviews_policy_id_backup_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."backup_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_retention_reviews" ADD CONSTRAINT "backup_retention_reviews_operation_id_infrastructure_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."infrastructure_operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_retention_reviews" ADD CONSTRAINT "backup_retention_reviews_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_policy_id_backup_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."backup_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_repository_id_backup_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."backup_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_operation_id_infrastructure_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."infrastructure_operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_policy_id_repository_id_resource_id_backup_policies_id_repository_id_resource_id_fk" FOREIGN KEY ("policy_id","repository_id","resource_id") REFERENCES "public"."backup_policies"("id","repository_id","resource_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_snapshots" ADD CONSTRAINT "backup_snapshots_repository_id_backup_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."backup_repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_snapshots" ADD CONSTRAINT "backup_snapshots_policy_id_backup_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."backup_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_snapshots" ADD CONSTRAINT "backup_snapshots_run_id_backup_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."backup_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_snapshots" ADD CONSTRAINT "backup_snapshots_policy_id_repository_id_resource_id_backup_policies_id_repository_id_resource_id_fk" FOREIGN KEY ("policy_id","repository_id","resource_id") REFERENCES "public"."backup_policies"("id","repository_id","resource_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "backup_policy_due" ON "backup_policies" USING btree ("enabled","next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "backup_run_window" ON "backup_runs" USING btree ("policy_id","window");--> statement-breakpoint
CREATE INDEX "backup_runs_resource" ON "backup_runs" USING btree ("resource_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "backup_snapshot_repository_restic" ON "backup_snapshots" USING btree ("repository_id","restic_id");