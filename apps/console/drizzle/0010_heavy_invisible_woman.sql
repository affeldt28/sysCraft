ALTER TABLE "security_events" DROP CONSTRAINT "security_event_kind";--> statement-breakpoint
ALTER TABLE "security_events" ADD CONSTRAINT "security_event_kind" CHECK ("security_events"."kind" IN ('detection','appsec_detection','manual_decision'));--> statement-breakpoint
UPDATE "security_events" SET "kind" = 'manual_decision' WHERE "scenario" LIKE 'syscraft:%';
