CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"agent_identity" text NOT NULL,
	"token_fingerprint" text NOT NULL,
	"envelope" text NOT NULL,
	"previous_envelope" text,
	"previous_expires_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"rotated_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_credentials_server_id_unique" UNIQUE("server_id"),
	CONSTRAINT "agent_credentials_agent_identity_unique" UNIQUE("agent_identity"),
	CONSTRAINT "agent_credential_status" CHECK ("agent_credentials"."status" IN ('active','rotating','revoked','expired'))
);
--> statement-breakpoint
CREATE TABLE "agent_enrollments" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"server_name" text NOT NULL,
	"expected_hostname" text,
	"group_id" text,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scopes" jsonb DEFAULT '["enroll"]'::jsonb NOT NULL,
	"re_enroll_server_id" text,
	"created_by" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"server_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_enrollments_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"result" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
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
);
--> statement-breakpoint
CREATE TABLE "database_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"subject_id" text NOT NULL,
	"purpose" text NOT NULL,
	"envelope" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "database_credential_purpose" CHECK ("database_credentials"."purpose" IN ('instance_admin','instance_monitor','application_user'))
);
--> statement-breakpoint
CREATE TABLE "database_grants" (
	"database_id" text NOT NULL,
	"user_id" text NOT NULL,
	"instance_id" text NOT NULL,
	"engine" text NOT NULL,
	"policy" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "database_grants_database_id_user_id_pk" PRIMARY KEY("database_id","user_id"),
	CONSTRAINT "database_grant_engine" CHECK (coalesce("database_grants"."policy"->>'engine' = "database_grants"."engine",false))
);
--> statement-breakpoint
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
);
--> statement-breakpoint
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
);
--> statement-breakpoint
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
CREATE TABLE "fleet_operation_targets" (
	"id" text PRIMARY KEY NOT NULL,
	"fleet_operation_id" text NOT NULL,
	"server_id" text NOT NULL,
	"operation_id" text,
	"order_index" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"error_code" text,
	"safe_message" text,
	"result" jsonb,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "fleet_operation_target_unique" UNIQUE("fleet_operation_id","server_id"),
	CONSTRAINT "fleet_operation_target_status" CHECK ("fleet_operation_targets"."status" IN ('Pending','Running','Succeeded','Failed','Cancelled','Skipped'))
);
--> statement-breakpoint
CREATE TABLE "fleet_operations" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"concurrency_limit" integer DEFAULT 2 NOT NULL,
	"rollout_strategy" text DEFAULT 'staggered' NOT NULL,
	"parameters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"requested_by" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "fleet_operations_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "fleet_operation_type" CHECK ("fleet_operations"."type" IN ('reconcile_status','rotate_credentials','agent_update','security_sync','proxy_check')),
	CONSTRAINT "fleet_operation_status" CHECK ("fleet_operations"."status" IN ('Pending','Running','Succeeded','PartiallyFailed','Failed','Cancelled')),
	CONSTRAINT "fleet_operation_strategy" CHECK ("fleet_operations"."rollout_strategy" IN ('staggered','canary','parallel'))
);
--> statement-breakpoint
CREATE TABLE "git_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"auth_type" text NOT NULL,
	"username" text,
	"fingerprint" text NOT NULL,
	"envelope" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "git_credential_auth_type" CHECK ("git_credentials"."auth_type" IN ('https_token','ssh_key'))
);
--> statement-breakpoint
CREATE TABLE "hosting_infrastructure" (
	"server_id" text PRIMARY KEY NOT NULL,
	"encrypted_secrets" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "maintenance_policies" (
	"id" text PRIMARY KEY NOT NULL,
	"website_id" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"schedule_cron" text NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"core_mode" text DEFAULT 'notify' NOT NULL,
	"container_auto_update" boolean DEFAULT false NOT NULL,
	"plugin_mode" text DEFAULT 'notify' NOT NULL,
	"theme_mode" text DEFAULT 'notify' NOT NULL,
	"require_backup" boolean DEFAULT true NOT NULL,
	"backup_max_age_hours" integer DEFAULT 24 NOT NULL,
	"last_run_at" timestamp with time zone,
	"next_run_at" timestamp with time zone,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "maintenance_policies_website_id_unique" UNIQUE("website_id"),
	CONSTRAINT "maintenance_core_mode" CHECK ("maintenance_policies"."core_mode" IN ('manual','notify','auto')),
	CONSTRAINT "maintenance_plugin_mode" CHECK ("maintenance_policies"."plugin_mode" IN ('manual','notify','auto')),
	CONSTRAINT "maintenance_theme_mode" CHECK ("maintenance_policies"."theme_mode" IN ('manual','notify','auto'))
);
--> statement-breakpoint
CREATE TABLE "maintenance_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"website_id" text NOT NULL,
	"policy_id" text,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"operation_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" text,
	"error_message" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "maintenance_run_trigger" CHECK ("maintenance_runs"."trigger" IN ('scheduled','manual')),
	CONSTRAINT "maintenance_run_status" CHECK ("maintenance_runs"."status" IN ('Pending','Running','Succeeded','Failed','Skipped'))
);
--> statement-breakpoint
CREATE TABLE "managed_databases" (
	"id" text PRIMARY KEY NOT NULL,
	"instance_id" text NOT NULL,
	"engine" text NOT NULL,
	"name" text NOT NULL,
	"owner_id" text,
	"encoding" text NOT NULL,
	"collation" text,
	"desired_state" text DEFAULT 'present' NOT NULL,
	"observed_state" text DEFAULT 'unknown' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "managed_database_owner" CHECK (("managed_databases"."engine"='postgres' AND "managed_databases"."owner_id" IS NOT NULL) OR ("managed_databases"."engine"='mariadb' AND "managed_databases"."owner_id" IS NULL)),
	CONSTRAINT "managed_database_encoding" CHECK (("managed_databases"."engine"='mariadb' AND "managed_databases"."encoding"='utf8mb4' AND "managed_databases"."collation" IS NOT NULL AND "managed_databases"."collation"='utf8mb4_unicode_ci') OR ("managed_databases"."engine"='postgres' AND "managed_databases"."encoding"='UTF8' AND "managed_databases"."collation" IS NULL)),
	CONSTRAINT "managed_database_desired_state" CHECK ("managed_databases"."desired_state" IN ('present','deleted'))
);
--> statement-breakpoint
CREATE TABLE "system_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"category" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"resource_type" text,
	"resource_id" text,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"read" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "system_notification_category" CHECK ("system_notifications"."category" IN ('maintenance','deployment','security','system')),
	CONSTRAINT "system_notification_severity" CHECK ("system_notifications"."severity" IN ('info','warning','critical'))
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
	"result" jsonb,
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
CREATE TABLE "placement_reservations" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"workload_type" text NOT NULL,
	"workload_name" text NOT NULL,
	"cpu_cores" double precision NOT NULL,
	"memory_mib" integer NOT NULL,
	"storage_mib" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'reserved' NOT NULL,
	"operation_id" text,
	"requested_by" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "placement_reservation_workload" CHECK ("placement_reservations"."workload_type" IN ('wordpress','database','container')),
	CONSTRAINT "placement_reservation_status" CHECK ("placement_reservations"."status" IN ('reserved','committed','released','expired'))
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"server_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"default_php_version" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "projects_slug_unique" UNIQUE("slug"),
	CONSTRAINT "projects_status" CHECK ("projects"."status" IN ('active','suspended')),
	CONSTRAINT "projects_default_php_version" CHECK ("projects"."default_php_version" ~ '^[1-9][0-9]?[.](0|[1-9][0-9]?)$')
);
--> statement-breakpoint
CREATE TABLE "rate_limit" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"last_request" double precision NOT NULL,
	CONSTRAINT "rate_limit_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roles_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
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
CREATE TABLE "security_events" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"native_id" text NOT NULL,
	"kind" text NOT NULL,
	"scenario" text NOT NULL,
	"source" text NOT NULL,
	"decision_count" integer NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "security_event_kind" CHECK ("security_events"."kind" IN ('detection','appsec_detection','manual_decision')),
	CONSTRAINT "security_event_decision_count" CHECK ("security_events"."decision_count" BETWEEN 0 AND 1000)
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
CREATE TABLE "server_group_members" (
	"group_id" text NOT NULL,
	"server_id" text NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_group_members_group_id_server_id_pk" PRIMARY KEY("group_id","server_id")
);
--> statement-breakpoint
CREATE TABLE "server_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_groups_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "server_labels" (
	"server_id" text NOT NULL,
	"key" text NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_labels_server_id_key_pk" PRIMARY KEY("server_id","key")
);
--> statement-breakpoint
CREATE TABLE "servers" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"hostname" text NOT NULL,
	"endpoint_ref" text NOT NULL,
	"transport_mode" text DEFAULT 'static' NOT NULL,
	"agent_identity" text,
	"protocol_version" text,
	"status" text DEFAULT 'Unavailable' NOT NULL,
	"connection_state" text DEFAULT 'Unknown' NOT NULL,
	"capabilities" jsonb,
	"agent_version" text,
	"last_connected_at" timestamp with time zone,
	"last_heartbeat_at" timestamp with time zone,
	"docker_available" boolean,
	"cpu_cores" integer,
	"memory_total_bytes" double precision,
	"memory_available_bytes" double precision,
	"disk_total_bytes" double precision,
	"disk_available_bytes" double precision,
	"running_containers" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "servers_transport_mode" CHECK ("servers"."transport_mode" IN ('static','outbound')),
	CONSTRAINT "servers_connection_state" CHECK ("servers"."connection_state" IN ('Online','Offline','Degraded','Stale','Unknown'))
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "application_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "server_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"server_id" text NOT NULL,
	"timestamp" timestamp with time zone NOT NULL,
	"cpu" double precision,
	"memory" double precision,
	"disk" double precision,
	"network_rx" double precision,
	"network_tx" double precision
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"role" text DEFAULT 'admin' NOT NULL,
	"disabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "user_role_assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"role_id" text NOT NULL,
	"scope_type" text NOT NULL,
	"project_id" text,
	"website_id" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ura_scope_type" CHECK ("user_role_assignments"."scope_type" IN ('project','website')),
	CONSTRAINT "ura_scope_target" CHECK (("user_role_assignments"."scope_type" = 'project' AND "user_role_assignments"."project_id" IS NOT NULL AND "user_role_assignments"."website_id" IS NULL) OR ("user_role_assignments"."scope_type" = 'website' AND "user_role_assignments"."website_id" IS NOT NULL AND "user_role_assignments"."project_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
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
CREATE TABLE "website_deployments" (
	"id" text PRIMARY KEY NOT NULL,
	"website_id" text NOT NULL,
	"operation_id" text,
	"repository_url" text NOT NULL,
	"branch" text NOT NULL,
	"tag" text,
	"commit_sha" text,
	"image_tag" text,
	"image_digest" text,
	"build_strategy" text NOT NULL,
	"build_status" text DEFAULT 'Pending' NOT NULL,
	"deployment_status" text DEFAULT 'Pending' NOT NULL,
	"actor" text NOT NULL,
	"log_excerpt" text,
	"config_snapshot" jsonb NOT NULL,
	"rollback_of_deployment_id" text,
	"is_active" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "website_deployment_strategy" CHECK ("website_deployments"."build_strategy" IN ('static','dockerfile'))
);
--> statement-breakpoint
CREATE TABLE "website_domains" (
	"hostname" text PRIMARY KEY NOT NULL,
	"website_id" text NOT NULL,
	"primary" boolean DEFAULT false NOT NULL,
	"tls_requested" boolean DEFAULT false NOT NULL,
	"observed_routing" jsonb,
	"dns_inspection" jsonb,
	"certificate_inspection" jsonb,
	"certificate_check_claimed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "website_environment_variables" (
	"id" text PRIMARY KEY NOT NULL,
	"environment_id" text NOT NULL,
	"key" text NOT NULL,
	"is_secret" boolean DEFAULT false NOT NULL,
	"plain_value" text,
	"encrypted_envelope" text,
	"fingerprint" text,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "website_env_vars_env_key" UNIQUE("environment_id","key")
);
--> statement-breakpoint
CREATE TABLE "website_environments" (
	"id" text PRIMARY KEY NOT NULL,
	"website_id" text NOT NULL,
	"name" text NOT NULL,
	"label" text NOT NULL,
	"domains" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cpu_cores" double precision,
	"memory_mib" integer,
	"access_mode" text DEFAULT 'public' NOT NULL,
	"allowed_cidrs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"auto_deploy_branch" text,
	"pending_restart" boolean DEFAULT false NOT NULL,
	"last_applied_at" timestamp with time zone,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "website_environments_site_name" UNIQUE("website_id","name"),
	CONSTRAINT "website_environment_name" CHECK ("website_environments"."name" IN ('production','staging','development')),
	CONSTRAINT "website_environment_access_mode" CHECK ("website_environments"."access_mode" IN ('public','basic_auth','ip_allowlist','basic_auth_and_ip'))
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
	"project_id" text,
	"source_website_id" text,
	"environment_kind" text DEFAULT 'production' NOT NULL,
	"last_synced_at" timestamp with time zone,
	"staging_config" jsonb,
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
CREATE INDEX "agent_credentials_expires" ON "agent_credentials" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX "agent_enrollments_expires" ON "agent_enrollments" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX "audit_timestamp" ON "audit_events" USING btree ("timestamp");
--> statement-breakpoint
CREATE INDEX "backup_policy_due" ON "backup_policies" USING btree ("enabled","next_run_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "backup_run_window" ON "backup_runs" USING btree ("policy_id","window");
--> statement-breakpoint
CREATE INDEX "backup_runs_resource" ON "backup_runs" USING btree ("resource_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "backup_snapshot_repository_restic" ON "backup_snapshots" USING btree ("repository_id","restic_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "database_associations_website_unique" ON "database_associations" USING btree ("website_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "database_associations_container_unique" ON "database_associations" USING btree ("database_id","container_resource_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "database_instances_id_engine_unique" ON "database_instances" USING btree ("id","engine");
--> statement-breakpoint
CREATE UNIQUE INDEX "database_instances_id_server_engine_unique" ON "database_instances" USING btree ("id","server_id","engine");
--> statement-breakpoint
CREATE UNIQUE INDEX "database_instances_name_unique" ON "database_instances" USING btree ("server_id","name") WHERE "database_instances"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "database_users_identity_unique" ON "database_users" USING btree ("instance_id","username",coalesce("account_host",'')) WHERE "database_users"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "database_users_id_instance_engine_unique" ON "database_users" USING btree ("id","instance_id","engine");
--> statement-breakpoint
CREATE UNIQUE INDEX "docker_resources_id_server_unique" ON "docker_resources" USING btree ("id","server_id");
--> statement-breakpoint
CREATE INDEX "maintenance_runs_website_created" ON "maintenance_runs" USING btree ("website_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "managed_databases_name_unique" ON "managed_databases" USING btree ("instance_id","name") WHERE "managed_databases"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "managed_databases_id_instance_engine_unique" ON "managed_databases" USING btree ("id","instance_id","engine");
--> statement-breakpoint
CREATE INDEX "system_notifications_read_created" ON "system_notifications" USING btree ("read","created_at");
--> statement-breakpoint
CREATE INDEX "operations_queue" ON "infrastructure_operations" USING btree ("status","lease_until");
--> statement-breakpoint
CREATE INDEX "operations_resource" ON "infrastructure_operations" USING btree ("resource_id");
--> statement-breakpoint
CREATE INDEX "placement_reservations_server_active" ON "placement_reservations" USING btree ("server_id","status","expires_at");
--> statement-breakpoint
CREATE INDEX "projects_server" ON "projects" USING btree ("server_id");
--> statement-breakpoint
CREATE INDEX "security_events_server_time" ON "security_events" USING btree ("server_id","occurred_at");
--> statement-breakpoint
CREATE INDEX "server_labels_key_value" ON "server_labels" USING btree ("key","value");
--> statement-breakpoint
CREATE UNIQUE INDEX "servers_endpoint_unique" ON "servers" USING btree ("endpoint_ref");
--> statement-breakpoint
CREATE UNIQUE INDEX "servers_agent_identity_unique" ON "servers" USING btree ("agent_identity") WHERE "servers"."agent_identity" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "snapshots_server_time" ON "server_snapshots" USING btree ("server_id","timestamp");
--> statement-breakpoint
CREATE INDEX "snapshots_timestamp" ON "server_snapshots" USING btree ("timestamp");
--> statement-breakpoint
CREATE UNIQUE INDEX "ura_user_project_unique" ON "user_role_assignments" USING btree ("user_id","project_id") WHERE "user_role_assignments"."scope_type" = 'project';
--> statement-breakpoint
CREATE UNIQUE INDEX "ura_user_website_unique" ON "user_role_assignments" USING btree ("user_id","website_id") WHERE "user_role_assignments"."scope_type" = 'website';
--> statement-breakpoint
CREATE INDEX "ura_project_idx" ON "user_role_assignments" USING btree ("project_id");
--> statement-breakpoint
CREATE INDEX "ura_website_idx" ON "user_role_assignments" USING btree ("website_id");
--> statement-breakpoint
CREATE INDEX "website_deployments_website_created" ON "website_deployments" USING btree ("website_id","created_at");
--> statement-breakpoint
CREATE INDEX "website_deployments_active" ON "website_deployments" USING btree ("website_id","is_active");
--> statement-breakpoint
CREATE UNIQUE INDEX "websites_id_server_unique" ON "websites" USING btree ("id","server_id");
--> statement-breakpoint
CREATE INDEX "websites_project" ON "websites" USING btree ("project_id");
--> statement-breakpoint
CREATE INDEX "websites_source_website" ON "websites" USING btree ("source_website_id");
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agent_credentials" ADD CONSTRAINT "agent_credentials_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agent_enrollments" ADD CONSTRAINT "agent_enrollments_group_id_server_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."server_groups"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agent_enrollments" ADD CONSTRAINT "agent_enrollments_re_enroll_server_id_servers_id_fk" FOREIGN KEY ("re_enroll_server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agent_enrollments" ADD CONSTRAINT "agent_enrollments_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agent_enrollments" ADD CONSTRAINT "agent_enrollments_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_destinations" ADD CONSTRAINT "backup_destinations_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_destinations" ADD CONSTRAINT "backup_destinations_credential_id_backup_secrets_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."backup_secrets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_database_id_managed_databases_id_fk" FOREIGN KEY ("database_id") REFERENCES "public"."managed_databases"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_volume_resource_id_docker_resources_id_fk" FOREIGN KEY ("volume_resource_id") REFERENCES "public"."docker_resources"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_repository_id_server_id_backup_repositories_id_server_id_fk" FOREIGN KEY ("repository_id","server_id") REFERENCES "public"."backup_repositories"("id","server_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_website_id_server_id_websites_id_server_id_fk" FOREIGN KEY ("website_id","server_id") REFERENCES "public"."websites"("id","server_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_policies" ADD CONSTRAINT "backup_policies_volume_resource_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("volume_resource_id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_repositories" ADD CONSTRAINT "backup_repositories_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_repositories" ADD CONSTRAINT "backup_repositories_credential_id_backup_secrets_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."backup_secrets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_repositories" ADD CONSTRAINT "backup_repositories_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_repositories" ADD CONSTRAINT "backup_repositories_destination_id_server_id_backup_destinations_id_server_id_fk" FOREIGN KEY ("destination_id","server_id") REFERENCES "public"."backup_destinations"("id","server_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_restores" ADD CONSTRAINT "backup_restores_snapshot_id_backup_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."backup_snapshots"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_restores" ADD CONSTRAINT "backup_restores_operation_id_infrastructure_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."infrastructure_operations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_retention_reviews" ADD CONSTRAINT "backup_retention_reviews_repository_id_backup_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."backup_repositories"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_retention_reviews" ADD CONSTRAINT "backup_retention_reviews_policy_id_backup_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."backup_policies"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_retention_reviews" ADD CONSTRAINT "backup_retention_reviews_operation_id_infrastructure_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."infrastructure_operations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_retention_reviews" ADD CONSTRAINT "backup_retention_reviews_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_policy_id_backup_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."backup_policies"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_repository_id_backup_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."backup_repositories"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_operation_id_infrastructure_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."infrastructure_operations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_policy_id_repository_id_resource_id_backup_policies_id_repository_id_resource_id_fk" FOREIGN KEY ("policy_id","repository_id","resource_id") REFERENCES "public"."backup_policies"("id","repository_id","resource_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_snapshots" ADD CONSTRAINT "backup_snapshots_repository_id_backup_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."backup_repositories"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_snapshots" ADD CONSTRAINT "backup_snapshots_policy_id_backup_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."backup_policies"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_snapshots" ADD CONSTRAINT "backup_snapshots_run_id_backup_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."backup_runs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "backup_snapshots" ADD CONSTRAINT "backup_snapshots_policy_id_repository_id_resource_id_backup_policies_id_repository_id_resource_id_fk" FOREIGN KEY ("policy_id","repository_id","resource_id") REFERENCES "public"."backup_policies"("id","repository_id","resource_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_associations" ADD CONSTRAINT "database_associations_database_id_instance_id_engine_managed_databases_id_instance_id_engine_fk" FOREIGN KEY ("database_id","instance_id","engine") REFERENCES "public"."managed_databases"("id","instance_id","engine") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_associations" ADD CONSTRAINT "database_associations_instance_id_server_id_engine_database_instances_id_server_id_engine_fk" FOREIGN KEY ("instance_id","server_id","engine") REFERENCES "public"."database_instances"("id","server_id","engine") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_associations" ADD CONSTRAINT "database_associations_website_id_server_id_websites_id_server_id_fk" FOREIGN KEY ("website_id","server_id") REFERENCES "public"."websites"("id","server_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_associations" ADD CONSTRAINT "database_associations_container_resource_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("container_resource_id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_grants" ADD CONSTRAINT "database_grants_database_id_instance_id_engine_managed_databases_id_instance_id_engine_fk" FOREIGN KEY ("database_id","instance_id","engine") REFERENCES "public"."managed_databases"("id","instance_id","engine") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_grants" ADD CONSTRAINT "database_grants_user_id_instance_id_engine_database_users_id_instance_id_engine_fk" FOREIGN KEY ("user_id","instance_id","engine") REFERENCES "public"."database_users"("id","instance_id","engine") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_admin_credential_id_database_credentials_id_fk" FOREIGN KEY ("admin_credential_id") REFERENCES "public"."database_credentials"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_monitor_credential_id_database_credentials_id_fk" FOREIGN KEY ("monitor_credential_id") REFERENCES "public"."database_credentials"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_volume_resource_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("volume_resource_id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_instances" ADD CONSTRAINT "database_instances_network_resource_id_server_id_docker_resources_id_server_id_fk" FOREIGN KEY ("network_resource_id","server_id") REFERENCES "public"."docker_resources"("id","server_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_users" ADD CONSTRAINT "database_users_credential_id_database_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."database_credentials"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "database_users" ADD CONSTRAINT "database_users_instance_id_engine_database_instances_id_engine_fk" FOREIGN KEY ("instance_id","engine") REFERENCES "public"."database_instances"("id","engine") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "docker_resources" ADD CONSTRAINT "docker_resources_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fleet_operation_targets" ADD CONSTRAINT "fleet_operation_targets_fleet_operation_id_fleet_operations_id_fk" FOREIGN KEY ("fleet_operation_id") REFERENCES "public"."fleet_operations"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fleet_operation_targets" ADD CONSTRAINT "fleet_operation_targets_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fleet_operation_targets" ADD CONSTRAINT "fleet_operation_targets_operation_id_infrastructure_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."infrastructure_operations"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fleet_operations" ADD CONSTRAINT "fleet_operations_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "git_credentials" ADD CONSTRAINT "git_credentials_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "hosting_infrastructure" ADD CONSTRAINT "hosting_infrastructure_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "maintenance_policies" ADD CONSTRAINT "maintenance_policies_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "maintenance_policies" ADD CONSTRAINT "maintenance_policies_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "maintenance_runs" ADD CONSTRAINT "maintenance_runs_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "maintenance_runs" ADD CONSTRAINT "maintenance_runs_policy_id_maintenance_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."maintenance_policies"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "managed_databases" ADD CONSTRAINT "managed_databases_owner_id_instance_id_engine_database_users_id_instance_id_engine_fk" FOREIGN KEY ("owner_id","instance_id","engine") REFERENCES "public"."database_users"("id","instance_id","engine") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "managed_databases" ADD CONSTRAINT "managed_databases_instance_id_engine_database_instances_id_engine_fk" FOREIGN KEY ("instance_id","engine") REFERENCES "public"."database_instances"("id","engine") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "infrastructure_operations" ADD CONSTRAINT "infrastructure_operations_resource_id_docker_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."docker_resources"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "infrastructure_operations" ADD CONSTRAINT "infrastructure_operations_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "infrastructure_operations" ADD CONSTRAINT "infrastructure_operations_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "placement_reservations" ADD CONSTRAINT "placement_reservations_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "placement_reservations" ADD CONSTRAINT "placement_reservations_operation_id_infrastructure_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."infrastructure_operations"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "placement_reservations" ADD CONSTRAINT "placement_reservations_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "security_credentials" ADD CONSTRAINT "security_credentials_installation_id_security_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."security_installations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "security_installations" ADD CONSTRAINT "security_installations_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "security_policies" ADD CONSTRAINT "security_policies_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "security_policies" ADD CONSTRAINT "security_policies_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_group_members" ADD CONSTRAINT "server_group_members_group_id_server_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."server_groups"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_group_members" ADD CONSTRAINT "server_group_members_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_groups" ADD CONSTRAINT "server_groups_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_labels" ADD CONSTRAINT "server_labels_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "server_snapshots" ADD CONSTRAINT "server_snapshots_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "website_components" ADD CONSTRAINT "website_components_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "website_deployments" ADD CONSTRAINT "website_deployments_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "website_deployments" ADD CONSTRAINT "website_deployments_operation_id_infrastructure_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."infrastructure_operations"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "website_deployments" ADD CONSTRAINT "website_deployments_actor_user_id_fk" FOREIGN KEY ("actor") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "website_domains" ADD CONSTRAINT "website_domains_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "website_environment_variables" ADD CONSTRAINT "website_environment_variables_environment_id_website_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."website_environments"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "website_environment_variables" ADD CONSTRAINT "website_environment_variables_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "website_environments" ADD CONSTRAINT "website_environments_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "website_environments" ADD CONSTRAINT "website_environments_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_id_docker_resources_id_fk" FOREIGN KEY ("id") REFERENCES "public"."docker_resources"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_source_website_id_websites_id_fk" FOREIGN KEY ("source_website_id") REFERENCES "public"."websites"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
