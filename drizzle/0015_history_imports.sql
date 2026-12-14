CREATE TABLE "history_import_receipts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" uuid NOT NULL CONSTRAINT "history_import_receipts_client_id_clients_id_fk" REFERENCES "clients"("id"),
  "issuer_cuit" text NOT NULL,
  "file_hash" text NOT NULL,
  "coverage_from" date NOT NULL,
  "coverage_to" date NOT NULL,
  "coverage_declared" boolean NOT NULL,
  "document_count" integer NOT NULL,
  "new_count" integer NOT NULL,
  "matched_count" integer NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "history_import_receipts_valid_check" CHECK (
    issuer_cuit ~ '^[0-9]{11}$' AND file_hash ~ '^[a-f0-9]{64}$'
    AND coverage_from <= coverage_to AND coverage_declared
    AND new_count >= 0 AND matched_count >= 0 AND document_count = new_count + matched_count
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX "history_import_receipts_repeat_unique" ON "history_import_receipts" ("client_id", "issuer_cuit", "file_hash", "coverage_from", "coverage_to", "coverage_declared");
--> statement-breakpoint
CREATE TABLE "history_fiscal_evidence" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "client_id" uuid NOT NULL CONSTRAINT "history_fiscal_evidence_client_id_clients_id_fk" REFERENCES "clients"("id"),
  "issuer_cuit" text NOT NULL,
  "environment" text DEFAULT 'produccion' NOT NULL,
  "point_of_sale" integer NOT NULL,
  "document_type" integer NOT NULL,
  "document_number" bigint NOT NULL,
  "document_date" date NOT NULL,
  "currency" text NOT NULL,
  "total_centavos" bigint NOT NULL,
  "exchange_rate" text NOT NULL,
  CONSTRAINT "history_fiscal_evidence_valid_check" CHECK (
    environment = 'produccion' AND issuer_cuit ~ '^[0-9]{11}$'
    AND point_of_sale BETWEEN 1 AND 99999 AND document_number BETWEEN 1 AND 99999999
    AND document_type IN (1,2,3,6,7,8,11,12,13) AND currency IN ('PES','DOL')
    AND total_centavos BETWEEN 0 AND 9007199254740991
    AND exchange_rate ~ '^[0-9]{1,9}(\.[0-9]{1,10})?$' AND exchange_rate::numeric > 0
    AND (currency <> 'PES' OR exchange_rate::numeric = 1)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX "history_fiscal_evidence_identity_unique" ON "history_fiscal_evidence" ("environment", "issuer_cuit", "point_of_sale", "document_type", "document_number");
--> statement-breakpoint
CREATE TABLE "history_import_observations" (
  "receipt_id" uuid NOT NULL CONSTRAINT "history_import_observations_receipt_fk" REFERENCES "history_import_receipts"("id"),
  "evidence_id" uuid NOT NULL CONSTRAINT "history_import_observations_evidence_fk" REFERENCES "history_fiscal_evidence"("id"),
  "authorization_code" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "history_import_observations_unique" ON "history_import_observations" ("receipt_id", "evidence_id");
--> statement-breakpoint
CREATE FUNCTION history_import_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'HISTORY_EVIDENCE_IMMUTABLE';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER history_import_receipts_immutable BEFORE UPDATE OR DELETE ON history_import_receipts FOR EACH ROW EXECUTE FUNCTION history_import_immutable();
--> statement-breakpoint
CREATE TRIGGER history_fiscal_evidence_immutable BEFORE UPDATE OR DELETE ON history_fiscal_evidence FOR EACH ROW EXECUTE FUNCTION history_import_immutable();
--> statement-breakpoint
CREATE TRIGGER history_import_observations_immutable BEFORE UPDATE OR DELETE ON history_import_observations FOR EACH ROW EXECUTE FUNCTION history_import_immutable();
