CREATE TABLE "database_associations" (
	"id" text PRIMARY KEY NOT NULL,
	"database_id" text NOT NULL,
	"instance_id" text NOT NULL,
	"server_id" text NOT NULL,
	"engine" text NOT NULL,
	"website_id" text,
	"container_resource_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "database_association_target" CHECK (("database_associations"."website_id" IS NOT NULL AND "database_associations"."container_resource_id" IS NULL AND "database_associations"."engine"='mariadb') OR ("database_associations"."website_id" IS NULL AND "database_associations"."container_resource_id" IS NOT NULL))
);--> statement-breakpoint
CREATE TABLE "database_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"subject_id" text NOT NULL,
	"purpose" text NOT NULL,
	"envelope" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "database_credential_purpose" CHECK ("database_credentials"."purpose" IN ('instance_admin','instance_monitor','application_user'))
);--> statement-breakpoint
CREATE TABLE "database_grants" (
	"database_id" text NOT NULL,
	"user_id" text NOT NULL,
	"instance_id" text NOT NULL,
	"engine" text NOT NULL,
	"policy" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "database_grants_database_id_user_id_pk" PRIMARY KEY("database_id","user_id"),
	CONSTRAINT "database_grant_engine" CHECK ("database_grants"."policy"->>'engine' = "database_grants"."engine")
);--> statement-breakpoint
CREATE TABLE "database_instances" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"name" text NOT NULL,
	"engine" text NOT NULL,
	"version" text NOT NULL,
	"purpose" text DEFAULT 'hosting' NOT NULL,
	"desired_state" text DEFAULT 'present' NOT NULL,
	"observed_state" text DEFAULT 'unknown' NOT NULL,
	"volume_resource_id" text,
	"network_resource_id" text,
	"cpu_cores" double precision NOT NULL,
	"memory_mib" integer NOT NULL,
	"max_connections" integer NOT NULL,
	"admin_credential_id" text NOT NULL,
	"monitor_credential_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "database_instance_engine_version" CHECK (("database_instances"."engine"='mariadb' AND "database_instances"."version"='11.8') OR ("database_instances"."engine"='postgres' AND "database_instances"."version"='18')),
	CONSTRAINT "database_instance_purpose" CHECK ("database_instances"."purpose" IN ('hosting','control_plane')),
	CONSTRAINT "database_instance_limits" CHECK ("database_instances"."cpu_cores" BETWEEN 0.1 AND 32 AND "database_instances"."memory_mib" BETWEEN 256 AND 65536 AND "database_instances"."max_connections" BETWEEN 10 AND 1000 AND "database_instances"."max_connections" <= "database_instances"."memory_mib"/4),
	CONSTRAINT "database_instance_separate_credentials" CHECK ("database_instances"."admin_credential_id" <> "database_instances"."monitor_credential_id"),
	CONSTRAINT "database_instance_desired_state" CHECK ("database_instances"."desired_state" IN ('present','stopped','deleted'))
);--> statement-breakpoint
CREATE TABLE "database_users" (
	"id" text PRIMARY KEY NOT NULL,
	"instance_id" text NOT NULL,
	"engine" text NOT NULL,
	"username" text NOT NULL,
	"account_host" text,
	"acknowledge_wildcard" boolean DEFAULT false NOT NULL,
	"credential_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "database_user_host_scope" CHECK (("database_users"."engine"='mariadb' AND "database_users"."account_host" IS NOT NULL AND ("database_users"."account_host" <> '%' OR "database_users"."acknowledge_wildcard")) OR ("database_users"."engine"='postgres' AND "database_users"."account_host" IS NULL AND NOT "database_users"."acknowledge_wildcard")),
	CONSTRAINT "database_user_status" CHECK ("database_users"."status" IN ('pending','active','disabled','missing','failed','deleted'))
);--> statement-breakpoint
CREATE TABLE "managed_databases" (
	"id" text PRIMARY KEY NOT NULL,
	"instance_id" text NOT NULL,
	"engine" text NOT NULL,
	"name" text NOT NULL,
	"encoding" text NOT NULL,
	"collation" text,
	"desired_state" text DEFAULT 'present' NOT NULL,
	"observed_state" text DEFAULT 'unknown' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "managed_database_encoding" CHECK (("managed_databases"."engine"='mariadb' AND "managed_databases"."encoding"='utf8mb4' AND "managed_databases"."collation"='utf8mb4_unicode_ci') OR ("managed_databases"."engine"='postgres' AND "managed_databases"."encoding"='UTF8' AND "managed_databases"."collation" IS NULL)),
	CONSTRAINT "managed_database_desired_state" CHECK ("managed_databases"."desired_state" IN ('present','deleted'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "database_associations_website_unique" ON "database_associations" USING btree ("website_id");--> statement-breakpoint
CREATE UNIQUE INDEX "database_associations_container_unique" ON "database_associations" USING btree ("database_id","container_resource_id");--> statement-breakpoint
CREATE UNIQUE INDEX "database_instances_id_engine_unique" ON "database_instances" USING btree ("id","engine");--> statement-breakpoint
CREATE UNIQUE INDEX "database_instances_id_server_engine_unique" ON "database_instances" USING btree ("id","server_id","engine");--> statement-breakpoint
CREATE UNIQUE INDEX "database_instances_name_unique" ON "database_instances" USING btree ("server_id","name") WHERE "database_instances"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "database_users_identity_unique" ON "database_users" USING btree ("instance_id","username",coalesce("account_host",'')) WHERE "database_users"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "database_users_id_instance_engine_unique" ON "database_users" USING btree ("id","instance_id","engine");--> statement-breakpoint
CREATE UNIQUE INDEX "managed_databases_name_unique" ON "managed_databases" USING btree ("instance_id","name") WHERE "managed_databases"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "managed_databases_id_instance_engine_unique" ON "managed_databases" USING btree ("id","instance_id","engine");--> statement-breakpoint
CREATE UNIQUE INDEX "docker_resources_id_server_unique" ON "docker_resources" USING btree ("id","server_id");--> statement-breakpoint
CREATE UNIQUE INDEX "websites_id_server_unique" ON "websites" USING btree ("id","server_id");--> statement-breakpoint
ALTER TABLE "database_associations" ADD CONSTRAINT "database_associations_database_id_instance_id_engine_managed_databases_id_instance_id_engine_fk" FOREIGN KEY ("database_id","instance_id","engine") REFERENCES "public"."managed_databases"("id","instance_id","engine") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_associations" ADD CONSTRAINT "database_associations_instance_id_server_id_engine_database_instances_id_server_id_engine_fk" FOREIGN KEY ("instance_id","server_id","engine") REFERENCES "public"."database_instances"("id","server_id","engine") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_associations" ADD CONSTRAINT "database_associations_website_id_server_id_websites_id_server_id_fk" FOREIGN KEY ("website_id","server_id") REFERENCES "public"."websites"("id","server_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_associations" ADD CONSTRAINT "database_associations_container_resource_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("container_resource_id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_grants" ADD CONSTRAINT "database_grants_database_id_instance_id_engine_managed_databases_id_instance_id_engine_fk" FOREIGN KEY ("database_id","instance_id","engine") REFERENCES "public"."managed_databases"("id","instance_id","engine") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_grants" ADD CONSTRAINT "database_grants_user_id_instance_id_engine_database_users_id_instance_id_engine_fk" FOREIGN KEY ("user_id","instance_id","engine") REFERENCES "public"."database_users"("id","instance_id","engine") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_admin_credential_id_database_credentials_id_fk" FOREIGN KEY ("admin_credential_id") REFERENCES "public"."database_credentials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_monitor_credential_id_database_credentials_id_fk" FOREIGN KEY ("monitor_credential_id") REFERENCES "public"."database_credentials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_volume_resource_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("volume_resource_id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_network_resource_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("network_resource_id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_users" ADD CONSTRAINT "database_users_credential_id_database_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."database_credentials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "database_users" ADD CONSTRAINT "database_users_instance_id_engine_database_instances_id_engine_fk" FOREIGN KEY ("instance_id","engine") REFERENCES "public"."database_instances"("id","engine") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "managed_databases" ADD CONSTRAINT "managed_databases_instance_id_engine_database_instances_id_engine_fk" FOREIGN KEY ("instance_id","engine") REFERENCES "public"."database_instances"("id","engine") ON DELETE no action ON UPDATE no action;
