CREATE TABLE "upload_fingerprints" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" uuid NOT NULL REFERENCES "clients"("id"),
  "sha256" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "upload_fingerprints_company_hash_unique" ON "upload_fingerprints" ("client_id", "sha256");
--> statement-breakpoint
CREATE TABLE "ocr_dispatch" (
  "row_id" uuid PRIMARY KEY NOT NULL REFERENCES "ocr_rows"("id") ON DELETE CASCADE,
  "attempt" uuid DEFAULT gen_random_uuid() NOT NULL,
  "sent_at" timestamp,
  "started_at" timestamp
);
--> statement-breakpoint
INSERT INTO "ocr_dispatch" ("row_id") SELECT "id" FROM "ocr_rows" WHERE "status" = 'PENDING';
