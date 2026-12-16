/**
 * Drizzle schema for facturas-arca (Neon Postgres / PGlite offline).
 *
 * Column sets follow the design. Deviations from the design's column lists are
 * called out inline: five `created_at` columns were added (batches, photos,
 * ocr_rows, invoices, issued_invoices, audit_log) for temporal ordering of the
 * review table — these are NOT part of the design's minimal column lists.
 *
 * DUAL STATUS MACHINE (documented here AND enforced by pipeline code):
 *
 *   `ocr_rows.status` owns confidence blocking. BLOCKED/CORRECTED are BRANCHES
 *   of a correction workflow, not a linear chain:
 *       PENDING ──► CONFIDENT ──► (emittable after review)
 *       PENDING ──► BLOCKED ──► CORRECTED ──► (emittable)
 *
 *   `invoices.status` owns the invoice lifecycle:
 *       PENDING → REVIEWED → APPROVED → EMITTING → EMITTED
 *       PENDING → REJECTED (with discardReason)
 *       EMITTING → EMIT_ERROR
 *
 *   Mapping (enforced by `src/domain/emission.ts`, not by the enum alone):
 *       BLOCKED   ⇒ the invoice stays PENDING (not emittable)
 *       CORRECTED => the invoice stays PENDING until explicit review confirmation
 */

import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  type AnyPgColumn,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { desc, sql } from "drizzle-orm";
import type { OcrFields } from "../../ports/ocr-provider";
import type { RecipientMode } from "@/domain/receipt";
import type { ApprovalSnapshot } from "@/domain/approval-snapshot";
import type { HistoryCurrency, HistoryDocumentType } from "@/lib/history-import/contract";
import type { NormalizedInvoiceRow } from "@/lib/invoice-import/contract";

/**
 * Where a row's CUIT came from. Distinguishes a registry-resolved CUIT (read
 * side, no human entry) from an OCR-extracted one and a manual correction, so
 * the review UI can label "resolved from registry" instead of implying the
 * accountant entered it.
 */
export type CuitSource = "ocr" | "registry" | "manual";

export const ocrRowStatus = pgEnum("ocr_row_status", [
  "PENDING",
  "CONFIDENT",
  "BLOCKED",
  "CORRECTED",
  // A crashed/failed extraction must be distinct from "in progress" (PENDING)
  // so the accountant can see and act on it (W7).
  "FAILED",
]);

export const invoiceStatus = pgEnum("invoice_status", [
  "PENDING",
  "REVIEWED",
  "APPROVED",
  "EMITTING",
  "EMITTED",
  "REJECTED",
  // EMIT_ERROR: transient failure, recoverable (the reservation replays its
  // pinned cbteNro). EMIT_FAILED: a PERMANENT ARCA rejection — terminal, never
  // re-queued by the recovery sweeper (W2).
  "EMIT_ERROR",
  "EMIT_FAILED",
]);

/**
 * Condición de IVA (AFIP). A pgEnum so the DB enforces the same finite set the
 * `CondicionIVA` domain type declares (ri, monotributista, exento,
 * consumidorFinal).
 */
export const condicionIva = pgEnum("condicion_iva", [
  "ri",
  "monotributista",
  "exento",
  "consumidorFinal",
]);

/** Fiscal lifecycle for the comprobante aggregate (independent from legacy invoices). */
export const comprobanteEstado = pgEnum("comprobante_estado", [
  "borrador",
  "pendiente",
  "aprobado",
  "rechazado",
  "incierto",
]);

/** ARCA environment in which a comprobante is issued. */
export const comprobanteAmbiente = pgEnum("comprobante_ambiente", [
  "homologacion",
  "produccion",
]);

/** Issuer conditions allowed on a comprobante snapshot (consumer final cannot issue). */
export const comprobanteEmisorCondicionIva = pgEnum("comprobante_emisor_condicion_iva", [
  "ri",
  "monotributista",
  "exento",
]);

/** The accountant — sole user (spec). */
export const accountant = pgTable("accountant", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
});

/** A client company under the accountant's management. */
export const clients = pgTable(
  "clients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cuit: text("cuit").notNull(),
    razonSocial: text("razon_social").notNull(),
    ptoVta: integer("pto_vta").notNull(),
    condicionIva: condicionIva("condicion_iva").notNull(),
  },
  (table) => [
    // A CUIT identifies exactly one client company — duplicate registration is
    // a data error, enforced at the DB.
    uniqueIndex("clients_cuit_unique").on(table.cuit),
  ],
);

/**
 * Global self-learning payer registry (accountant-wide). Unique PARTIAL indexes
 * on cbu/cvu/alias so multiple NULLs coexist while any real value is unique.
 */
export const payers = pgTable(
  "payers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cbu: text("cbu"),
    cvu: text("cvu"),
    alias: text("alias"),
    name: text("name").notNull(),
    cuit: text("cuit"),
    learnedFrom: text("learned_from").notNull().default("manual"),
  },
  (table) => [
    uniqueIndex("payers_cbu_unique")
      .on(table.cbu)
      .where(sql`${table.cbu} IS NOT NULL`),
    uniqueIndex("payers_cvu_unique")
      .on(table.cvu)
      .where(sql`${table.cvu} IS NOT NULL`),
    uniqueIndex("payers_alias_unique")
      .on(table.alias)
      .where(sql`${table.alias} IS NOT NULL`),
  ],
);

/** A group of photos uploaded for one client (no auto-attribution). */
export const batches = pgTable("batches", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().default(sql`'Lote ' || to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS')`),
  closedAt: timestamp("closed_at"),
  clientId: uuid("client_id")
    .notNull()
    .references(() => clients.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** One receipt photo within a batch. */
export const photos = pgTable("photos", {
  id: uuid("id").primaryKey().defaultRandom(),
  batchId: uuid("batch_id")
    .notNull()
    .references(() => batches.id),
  storageKey: text("storage_key").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const uploadFingerprints = pgTable("upload_fingerprints", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  sha256: text("sha256").notNull(),
}, table => [uniqueIndex("upload_fingerprints_company_hash_unique").on(table.clientId, table.sha256)]);

/** One OCR-extracted row per photo. */
export const ocrRows = pgTable(
  "ocr_rows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    photoId: uuid("photo_id")
      .notNull()
      .references(() => photos.id),
    fields: jsonb("fields").$type<OcrFields>().notNull(),
    confidence: jsonb("confidence").$type<Record<string, number>>().notNull(),
    // Checksum-validated CUIT, or null when absent (registry resolution).
    cuit: text("cuit"),
    // Which source produced `cuit`: the OCR image, the registry read side, or a
    // manual correction. Absence is only flagged for an identified recipient.
    cuitSource: text("cuit_source").$type<CuitSource>(),
    recipientMode: text("recipient_mode").$type<RecipientMode>().notNull().default("consumer_final"),
    recipientModeSource: text("recipient_mode_source").notNull().default("upload_default"),
    taxRate: numeric("tax_rate", { mode: "number" }),
    status: ocrRowStatus("status").notNull().default("PENDING"),
    // Set when a PENDING row's async OCR fails (status FAILED) — the reason the
    // extraction crashed, surfaced to the accountant (W7).
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    check(
      "ocr_rows_cuit_source_check",
      sql`${table.cuitSource} IN ('ocr', 'registry', 'manual')`,
    ),
    check("ocr_rows_recipient_mode_check", sql`${table.recipientMode} IN ('consumer_final', 'identified')`),
    check("ocr_rows_tax_rate_check", sql`${table.taxRate} IN (10.5, 21, 27)`),
  ],
);

export const ocrDispatch = pgTable("ocr_dispatch", {
  rowId: uuid("row_id").primaryKey().references(() => ocrRows.id, { onDelete: "cascade" }),
  attempt: uuid("attempt").notNull().defaultRandom(),
  sentAt: timestamp("sent_at"),
  startedAt: timestamp("started_at"),
});

/**
 * The invoice derived from an OCR row (materialized at review time). Receptor
 * amounts are bigint centavos; the receptor document number is bigint because a
 * CUIT is 11 digits (~2.0e10–3.5e10) and overflows a 32-bit `integer`.
 */
export const invoiceImportReceipts = pgTable("invoice_import_receipts", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  batchId: uuid("batch_id").notNull().references(() => batches.id),
  fileName: text("file_name").notNull(),
  fileHash: text("file_hash").notNull(),
  binding: text("binding").notNull(),
  newCount: integer("new_count").notNull(),
  matchedCount: integer("matched_count").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, table => [uniqueIndex("invoice_import_receipts_binding_unique").on(table.clientId, table.binding)]);

export const excelInvoiceRows = pgTable("excel_invoice_rows", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  batchId: uuid("batch_id").notNull().references(() => batches.id),
  receiptId: uuid("receipt_id").notNull().references(() => invoiceImportReceipts.id),
  externalReference: text("external_reference").notNull(),
  contentHash: text("content_hash").notNull(),
  original: jsonb("original").$type<NormalizedInvoiceRow>().notNull(),
  data: jsonb("data").$type<NormalizedInvoiceRow>().notNull(),
  revision: integer("revision").notNull().default(1),
  deletedAt: timestamp("deleted_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, table => [
  uniqueIndex("excel_invoice_rows_client_reference_unique").on(table.clientId, table.externalReference),
  check("excel_invoice_rows_revision_check", sql`${table.revision} > 0`),
]);

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ocrRowId: uuid("ocr_row_id").references(() => ocrRows.id),
    excelRowId: uuid("excel_row_id").references(() => excelInvoiceRows.id),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    status: invoiceStatus("status").notNull().default("PENDING"),
    cbteTipo: integer("cbte_tipo"), // 1|6|11 — resolved by policy once receptor is known
    approvalSnapshot: jsonb("approval_snapshot").$type<ApprovalSnapshot>(),
    discardReason: text("discard_reason"),
    receptorDocTipo: integer("receptor_doc_tipo"),
    receptorDocNro: bigint("receptor_doc_nro", { mode: "number" }),
    // WSFEv1 `CondicionIVAReceptorId` (RG 5616): 1 RI, 4 Exento, 5 CF, 6
    // Monotributista. This is SEPARATE from `receptorDocTipo` (80 CUIT / 99 CF).
    condicionIvaReceptorId: integer("condicion_iva_receptor_id"),
    receptorRazonSocial: text("receptor_razon_social"),
    fechaEmision: date("fecha_emision"),
    fechaVto: date("fecha_vto"),
    moneda: text("moneda"),
    // numeric with mode:"number" so the port's `cotizacion: number` does not
    // require a string↔number cast at the boundary.
    cotizacion: numeric("cotizacion", { mode: "number" }),
    importeNetoCentavos: bigint("importe_neto_centavos", { mode: "number" }),
    importeIvaCentavos: bigint("importe_iva_centavos", { mode: "number" }),
    taxRate: numeric("tax_rate", { mode: "number" }),
    importeTotalCentavos: bigint("importe_total_centavos", { mode: "number" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    // ARCA only accepts comprobante types 1 (Factura A), 6 (Factura B), and
    // 11 (Factura C). The DB rejects anything else before ARCA is contacted.
    check("invoices_exactly_one_source_check", sql`(${table.ocrRowId} IS NOT NULL)::integer + (${table.excelRowId} IS NOT NULL)::integer = 1`),
    uniqueIndex("invoices_excel_row_unique").on(table.excelRowId),
    check("invoices_cbte_tipo_check", sql`${table.cbteTipo} IN (1, 6, 11)`),
  ],
);

export const emissionRequests = pgTable("emission_requests", {
  id: uuid("id").primaryKey(),
  scope: text("scope").notNull(),
  invoiceIds: jsonb("invoice_ids").$type<string[]>().notNull(),
  confirmedEnvironment: text("confirmed_environment").$type<import("@/adapters/arca/constants").ArcaEnvironment>(),
  attempt: uuid("attempt").notNull().defaultRandom(),
  dispatchedAt: timestamp("dispatched_at"),
  failedAt: timestamp("failed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, table => [
  check("emission_requests_confirmed_environment_check", sql`${table.confirmedEnvironment} IN ('homologacion', 'production')`),
]);

export const emissionRequestItems = pgTable("emission_request_items", {
  invoiceId: uuid("invoice_id").primaryKey().references(() => invoices.id),
  requestId: uuid("request_id").notNull().references(() => emissionRequests.id),
  state: text("state").$type<"queued" | "processing" | "completed">().notNull().default("queued"),
  result: jsonb("result").$type<import("@/lib/emission/emission-service").EmissionBatchResult>(),
}, table => [
  check("emission_request_items_state_check", sql`${table.state} IN ('queued', 'processing', 'completed')`),
]);

/**
 * Durable fiscal reservations. NULL CAE remains a blocker until reconciled.
 * Environment provenance is nullable only for unknown legacy records (fail closed).
 * Uniqueness pins identity; emission_series_claims additionally serializes dispatch.
 */
export const issuedInvoices = pgTable(
  "issued_invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    environment: text("environment").$type<"production" | "homologacion">(),
    cuit: text("cuit").notNull(),
    ptoVta: integer("pto_vta").notNull(),
    cbteTipo: integer("cbte_tipo").notNull(),
    cbteNro: bigint("cbte_nro", { mode: "number" }).notNull(),
    // Nullable: a reservation row (emission in flight or EMIT_ERROR) has no CAE
    // yet. Dispatch additionally requires the durable series claim.
    cae: text("cae"),
    caeFchVto: date("cae_fch_vto"),
    // Every other money column carries the `_centavos` suffix; this one must too.
    importeTotalCentavos: bigint("importe_total_centavos", {
      mode: "number",
    }).notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    // ARCA's canonical duplicate signal is (cuit, ptoVta, cbteTipo, cbteNro).
    // This constraint pins local identity; it does not serialize network dispatch.
    unique("issued_invoices_idempotency").on(
      table.environment,
      table.cuit,
      table.ptoVta,
      table.cbteTipo,
      table.cbteNro,
    ).nullsNotDistinct(),
    check("issued_invoices_environment_check", sql`${table.environment} IN ('homologacion', 'production')`),
    // The fiscal identity of an emission is the INVOICE row, not the number.
    // One invoice can have AT MOST one reservation regardless of which number
    // the (concurrent) allocator picked — this is the real guard against a
    // second invoice for the same sale (C3).
    uniqueIndex("issued_invoices_invoice_id_unique").on(table.invoiceId),
  ],
);

/** Immutable audit trail. */
export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  payload: jsonb("payload"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  invoiceId: uuid("invoice_id").references(() => invoices.id),
  rowId: uuid("row_id").references(() => ocrRows.id),
});

/** Per-client wsfe delegation authorizations. */
export const delegations = pgTable(
  "delegations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    cuit: text("cuit").notNull(),
    enabled: boolean("enabled").notNull().default(true),
  },
  (table) => [
    // A client has AT MOST ONE delegation row. Without this, concurrent
    // enable/disable on a zero-row client (or any future stray insert) can
    // create TWO rows and the emission service's `some(enabled)` guard would be
    // satisfied by whichever arbitrary row the DB returns (W3).
    uniqueIndex("delegations_client_unique").on(table.clientId),
  ],
);

/** The single-row key for the `credentials` table (one global credential). */
export const CREDENTIALS_SCOPE = "singleton";

/** The accountant's encrypted ARCA X.509 certificate + key (AES-256-GCM). */
export const credentials = pgTable(
  "credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Constant scope column whose unique index enforces the single-row
    // invariant at the DB (a concurrent upload can never insert a second row).
    scope: text("scope").notNull().default(CREDENTIALS_SCOPE),
    certPem: text("cert_pem").notNull(),
    keyCiphertext: text("key_ciphertext").notNull(),
    iv: text("iv").notNull(),
    authTag: text("auth_tag").notNull(),
  },
  (table) => [
    uniqueIndex("credentials_singleton_unique").on(table.scope),
  ],
);

/**
 * WSAA ticket cache — one row per ARCA service (`wsfe`, `ws_sr_constancia_inscripcion`).
 *
 * The `service` primary key makes the two TAs cache INDEPENDENTLY (design: keys
 * `ta:wsfe` and `ta:padron`). Timestamps are epoch milliseconds (bigint) so the
 * cache logic compares integers — no Date/timezone ambiguity between PGlite and
 * Neon. This DB-backed cache is required because the app runs on serverless
 * (Next.js): a process-memory cache does NOT survive across invocations.
 */
export const taCache = pgTable("ta_cache", {
  service: text("service").primaryKey(),
  token: text("token").notNull(),
  sign: text("sign").notNull(),
  expiresAtMs: bigint("expires_at_ms", { mode: "number" }).notNull(),
  issuedAtMs: bigint("issued_at_ms", { mode: "number" }).notNull(),
});

/** Durable, unlinked file cleanup outbox; never contains receipt contents. */
export const receiptCleanup = pgTable("receipt_cleanup", {
  id: uuid("id").primaryKey().defaultRandom(),
  rowId: uuid("row_id").notNull().unique(),
  storageKey: text("storage_key").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  completedAt: timestamp("completed_at"),
});

/** Durable series claim: lease expiry is evidence of uncertainty, never takeover permission. */
export const emissionSeriesClaims = pgTable("emission_series_claims", {
  seriesKey: text("series_key").primaryKey(),
  owner: text("owner"),
  leaseExpiresAtMs: bigint("lease_expires_at_ms", { mode: "number" }).notNull(),
  uncertain: boolean("uncertain").notNull().default(false),
  /** Timestamp at which an uncertain outcome became eligible for reconciliation. */
  uncertainSinceMs: bigint("uncertain_since_ms", { mode: "number" }),
});
export const historyImportReceipts = pgTable("history_import_receipts", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  issuerCuit: text("issuer_cuit").notNull(),
  fileHash: text("file_hash").notNull(),
  from: date("coverage_from").notNull(),
  to: date("coverage_to").notNull(),
  coverageDeclared: boolean("coverage_declared").notNull(),
  documentCount: integer("document_count").notNull(),
  newCount: integer("new_count").notNull(),
  matchedCount: integer("matched_count").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, table => [
  uniqueIndex("history_import_receipts_repeat_unique").on(table.clientId, table.issuerCuit, table.fileHash, table.from, table.to, table.coverageDeclared),
  check("history_import_receipts_valid_check", sql`${table.issuerCuit} ~ '^[0-9]{11}$' AND ${table.fileHash} ~ '^[a-f0-9]{64}$' AND ${table.from} <= ${table.to} AND ${table.coverageDeclared} AND ${table.newCount} >= 0 AND ${table.matchedCount} >= 0 AND ${table.documentCount} = ${table.newCount} + ${table.matchedCount}`),
]);

export const historyFiscalEvidence = pgTable("history_fiscal_evidence", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  issuerCuit: text("issuer_cuit").notNull(),
  environment: text("environment").$type<"produccion">().notNull().default("produccion"),
  pointOfSale: integer("point_of_sale").notNull(),
  documentType: integer("document_type").$type<HistoryDocumentType>().notNull(),
  documentNumber: bigint("document_number", { mode: "number" }).notNull(),
  date: date("document_date").notNull(),
  currency: text("currency").$type<HistoryCurrency>().notNull(),
  totalCentavos: bigint("total_centavos", { mode: "number" }).notNull(),
  exchangeRate: text("exchange_rate").notNull(),
}, table => [
  uniqueIndex("history_fiscal_evidence_identity_unique").on(table.environment, table.issuerCuit, table.pointOfSale, table.documentType, table.documentNumber),
  check("history_fiscal_evidence_valid_check", sql`${table.environment} = 'produccion' AND ${table.issuerCuit} ~ '^[0-9]{11}$' AND ${table.pointOfSale} BETWEEN 1 AND 99999 AND ${table.documentNumber} BETWEEN 1 AND 99999999 AND ${table.documentType} IN (1,2,3,6,7,8,11,12,13) AND ${table.currency} IN ('PES','DOL') AND ${table.totalCentavos} BETWEEN 0 AND 9007199254740991 AND ${table.exchangeRate} ~ '^[0-9]{1,9}(\\.[0-9]{1,10})?$' AND ${table.exchangeRate}::numeric > 0 AND (${table.currency} <> 'PES' OR ${table.exchangeRate}::numeric = 1)`),
]);

export const historyImportObservations = pgTable("history_import_observations", {
  receiptId: uuid("receipt_id").notNull(),
  evidenceId: uuid("evidence_id").notNull(),
  authorizationCode: text("authorization_code"),
}, table => [
  uniqueIndex("history_import_observations_unique").on(table.receiptId, table.evidenceId),
  foreignKey({ name: "history_import_observations_receipt_fk", columns: [table.receiptId], foreignColumns: [historyImportReceipts.id] }),
  foreignKey({ name: "history_import_observations_evidence_fk", columns: [table.evidenceId], foreignColumns: [historyFiscalEvidence.id] }),
]);

/** Permanent one-shot marker; no automatic retry or marker deletion is supported. */
export const diagnosticIssuance = pgTable("diagnostic_issuance", {
  tupleKey: text("tuple_key").primaryKey(),
  authorizationHash: text("authorization_hash").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * Fiscal comprobante draft/result record. Monetary values are integer centavos
 * (bigint in PostgreSQL), never floating point. `empresaId` points to the
 * configured issuer; the issuer CUIT/condition are retained as an explicit
 * snapshot so a later emission cannot silently change fiscal identity.
 */
export const comprobantes = pgTable(
  "comprobantes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    empresaId: uuid("empresa_id")
      .notNull()
      .references(() => clients.id),
    ambiente: comprobanteAmbiente("ambiente").notNull(),
    emisorCuit: text("emisor_cuit").notNull(),
    emisorCondicionIva: comprobanteEmisorCondicionIva("emisor_condicion_iva").notNull(),
    cbteTipo: integer("cbte_tipo").notNull(),
    ptoVta: integer("pto_vta").notNull(),
    cbteNro: bigint("cbte_nro", { mode: "number" }),
    concepto: integer("concepto").notNull().default(1),
    serviceFrom: date("service_from"),
    serviceTo: date("service_to"),
    paymentDue: date("payment_due"),
    docTipo: integer("doc_tipo").notNull(),
    docNro: text("doc_nro").notNull(),
    condicionIvaReceptor: integer("condicion_iva_receptor").notNull(),
    fecha: date("fecha").notNull(),
    importeNetoCentavos: bigint("importe_neto_centavos", { mode: "number" }).notNull(),
    importeIvaCentavos: bigint("importe_iva_centavos", { mode: "number" }).notNull(),
    importeExentoCentavos: bigint("importe_exento_centavos", { mode: "number" }).notNull(),
    importeTributosCentavos: bigint("importe_tributos_centavos", { mode: "number" }).notNull(),
    importeTotalCentavos: bigint("importe_total_centavos", { mode: "number" }).notNull(),
    items: jsonb("items").notNull().default(sql`'[]'::jsonb`),
    estado: comprobanteEstado("estado").notNull().default("borrador"),
    cae: text("cae"),
    caeVto: date("cae_vto"),
    resultado: text("resultado"),
    observaciones: text("observaciones"),
    errores: text("errores"),
    idempotencyKey: text("idempotency_key").notNull(),
    comprobanteAsociadoId: uuid("comprobante_asociado_id").references((): AnyPgColumn => comprobantes.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("comprobantes_idempotency_key_unique").on(table.empresaId, table.idempotencyKey),
    index("comprobantes_incierto_empresa_created_at_idx").on(table.empresaId, desc(table.createdAt)),
    uniqueIndex("comprobantes_fiscal_identity_unique")
      .on(table.ambiente, table.emisorCuit, table.ptoVta, table.cbteTipo, table.cbteNro)
      .where(sql`${table.cbteNro} IS NOT NULL AND ${table.estado} <> 'rechazado'`),
    check("comprobantes_emisor_cuit_check", sql`${table.emisorCuit} ~ '^[0-9]{11}$'`),
    check("comprobantes_pto_vta_check", sql`${table.ptoVta} BETWEEN 1 AND 99999`),
    check("comprobantes_cbte_nro_check", sql`${table.cbteNro} IS NULL OR ${table.cbteNro} BETWEEN 1 AND 99999999`),
    check("comprobantes_cbte_tipo_check", sql`${table.cbteTipo} IN (1, 2, 3, 6, 7, 8, 11, 12, 13)`),
    check("comprobantes_concepto_check", sql`${table.concepto} IN (1, 2, 3)`),
    check("comprobantes_aprobado_requirements_check", sql`${table.estado} <> 'aprobado' OR (${table.cae} IS NOT NULL AND ${table.caeVto} IS NOT NULL AND ${table.cbteNro} IS NOT NULL)`),
    check("comprobantes_pendiente_requirements_check", sql`${table.estado} <> 'pendiente' OR ${table.cbteNro} IS NOT NULL`),
    check("comprobantes_incierto_require_number_check", sql`${table.estado} <> 'incierto' OR ${table.cbteNro} IS NOT NULL`),
    check("comprobantes_importes_non_negative_check", sql`${table.importeNetoCentavos} >= 0 AND ${table.importeIvaCentavos} >= 0 AND ${table.importeExentoCentavos} >= 0 AND ${table.importeTributosCentavos} >= 0 AND ${table.importeTotalCentavos} >= 0`),
    check("comprobantes_importes_total_check", sql`${table.importeTotalCentavos} = ${table.importeNetoCentavos} + ${table.importeIvaCentavos} + ${table.importeExentoCentavos} + ${table.importeTributosCentavos}`),
  ],
);
