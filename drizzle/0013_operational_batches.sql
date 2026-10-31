ALTER TABLE "batches" ADD COLUMN "name" text;
--> statement-breakpoint
UPDATE "batches" SET "name" = 'Lote ' || to_char("created_at", 'YYYY-MM-DD') || ' · ' || left("id"::text, 8);
--> statement-breakpoint
ALTER TABLE "batches" ALTER COLUMN "name" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "batches" ALTER COLUMN "name" SET DEFAULT 'Lote ' || to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS');
--> statement-breakpoint
ALTER TABLE "batches" ADD COLUMN "closed_at" timestamp;
