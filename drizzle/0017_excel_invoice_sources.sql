CREATE TABLE "excel_invoice_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"external_reference" text NOT NULL,
	"content_hash" text NOT NULL,
	"original" jsonb NOT NULL,
	"data" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "excel_invoice_rows_revision_check" CHECK ("excel_invoice_rows"."revision" > 0)
);
--> statement-breakpoint
CREATE TABLE "invoice_import_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"file_hash" text NOT NULL,
	"binding" text NOT NULL,
	"new_count" integer NOT NULL,
	"matched_count" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoices" ALTER COLUMN "ocr_row_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "comprobantes" ADD COLUMN "service_from" date;--> statement-breakpoint
ALTER TABLE "comprobantes" ADD COLUMN "service_to" date;--> statement-breakpoint
ALTER TABLE "comprobantes" ADD COLUMN "payment_due" date;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "excel_row_id" uuid;--> statement-breakpoint
ALTER TABLE "excel_invoice_rows" ADD CONSTRAINT "excel_invoice_rows_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "excel_invoice_rows" ADD CONSTRAINT "excel_invoice_rows_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "excel_invoice_rows" ADD CONSTRAINT "excel_invoice_rows_receipt_id_invoice_import_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."invoice_import_receipts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_import_receipts" ADD CONSTRAINT "invoice_import_receipts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_import_receipts" ADD CONSTRAINT "invoice_import_receipts_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "excel_invoice_rows_client_reference_unique" ON "excel_invoice_rows" USING btree ("client_id","external_reference");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_import_receipts_binding_unique" ON "invoice_import_receipts" USING btree ("client_id","binding");--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_excel_row_id_excel_invoice_rows_id_fk" FOREIGN KEY ("excel_row_id") REFERENCES "public"."excel_invoice_rows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_excel_row_unique" ON "invoices" USING btree ("excel_row_id");--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_exactly_one_source_check" CHECK (("invoices"."ocr_row_id" IS NOT NULL)::integer + ("invoices"."excel_row_id" IS NOT NULL)::integer = 1);