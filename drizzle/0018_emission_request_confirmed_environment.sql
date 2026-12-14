ALTER TABLE "emission_requests" ADD COLUMN "confirmed_environment" text;--> statement-breakpoint
ALTER TABLE "emission_requests" ADD CONSTRAINT "emission_requests_confirmed_environment_check" CHECK ("emission_requests"."confirmed_environment" IN ('homologacion', 'production'));
