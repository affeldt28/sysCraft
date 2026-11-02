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
	CONSTRAINT "security_event_kind" CHECK ("security_events"."kind" IN ('detection','appsec_detection')),
	CONSTRAINT "security_event_decision_count" CHECK ("security_events"."decision_count" BETWEEN 0 AND 1000)
);
--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "security_events_server_time" ON "security_events" USING btree ("server_id","occurred_at");