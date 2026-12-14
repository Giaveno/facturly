CREATE TABLE "emission_request_items" (
	"invoice_id" uuid PRIMARY KEY NOT NULL,
	"request_id" uuid NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"result" jsonb,
	CONSTRAINT "emission_request_items_state_check" CHECK ("emission_request_items"."state" IN ('queued', 'processing', 'completed'))
);
--> statement-breakpoint
CREATE TABLE "emission_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"invoice_ids" jsonb NOT NULL,
	"attempt" uuid DEFAULT gen_random_uuid() NOT NULL,
	"dispatched_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "emission_request_items" ADD CONSTRAINT "emission_request_items_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emission_request_items" ADD CONSTRAINT "emission_request_items_request_id_emission_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."emission_requests"("id") ON DELETE no action ON UPDATE no action;