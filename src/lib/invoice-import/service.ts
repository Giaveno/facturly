import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/types";
import { clients, excelInvoiceRows, invoiceImportReceipts, invoices } from "@/lib/db/schema";
import { selectUploadBatch } from "@/lib/batches/batches";
import { parseInvoiceWorkbook } from "./parser";
import { INVOICE_EDIT_VERSION, type NormalizedInvoiceRow, type InvoiceEditableDraft, type InvoiceImportIssue } from "./contract";
import type { ArcaGateway } from "@/ports/arca-gateway";
import { approveConfirmedExcelLocked, InvoiceStateError, type Clock } from "@/lib/review/workflow";
import { validateInvoiceOverrides } from "./overrides";
import { validateInvoiceSelection } from "./selection";
import { assertArcaDateWindow, ComprobanteEmissionError } from "@/lib/emission/comprobante-emission-service";
import { isValidCuit } from "@/domain/cuit";
import { lookupExcelRecipients, type PreviewLookupOptions } from "@/lib/review/recipient-condition";
import { isVerifiedRecipientCondition, type VerifiedRecipientCondition } from "@/domain/review-fiscal-data";
import { readEmissionsEnabled } from "@/adapters/arca/emissions";
import { batchReviewEnabled } from "@/lib/emission/batch-pilot-config";
import { pilotCaps } from "@/lib/emission/production-batch-preflight";
import { pilotPreview } from "./pilot-rehearsal";
import { simulateExcelBatch } from "./simulation";
import { cbteTipo } from "@/domain/policy";

export class InvoiceImportError extends Error {
  constructor(public status: number, message: string, public errors?: import("./contract").InvoiceImportIssue[]) { super(message); }
}
export interface InvoiceImportInput {
  clientId: string;
  bytes: Uint8Array;
  fileName: string;
  environment: "homologacion" | "production";
  overrides?: unknown;
  selection?: unknown;
}
export interface InvoiceImportApprovalDependencies { gateway: () => ArcaGateway | Promise<ArcaGateway>; clock?: Clock }
export interface InvoiceImportConfirmation extends InvoiceImportInput { binding: string; expectedConditions?: Record<string, VerifiedRecipientCondition> }
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
function previewBinding(binding: string, conditions: Record<string, VerifiedRecipientCondition>) {
  const entries = Object.entries(conditions).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? hash(JSON.stringify([binding, entries])) : binding;
}
function invoiceContent(row: NormalizedInvoiceRow) {
  const { row: position, ...data } = row;
  void position;
  return data;
}
export function invoiceContentHash(row: NormalizedInvoiceRow) {
  return hash(JSON.stringify(invoiceContent(row)));
}
function parseForClient(input: InvoiceImportInput, client: typeof clients.$inferSelect) {
  if (client.condicionIva === "consumidorFinal") throw new InvoiceImportError(409, "La empresa seleccionada no puede emitir facturas.");
  const fileHash = hash(input.bytes);
  const original = parseInvoiceWorkbook({ bytes: input.bytes, issuerCondition: client.condicionIva });
  const sourceRows = original.drafts?.map(draft => draft.row) ?? [];
  const selection = validateInvoiceSelection(input.selection, sourceRows);
  const overrides = validateInvoiceOverrides(input.overrides, sourceRows);
  const parsed = parseInvoiceWorkbook({ bytes: input.bytes, issuerCondition: client.condicionIva, overrides, selection });
  const binding = hash(JSON.stringify({ version: INVOICE_EDIT_VERSION, client, environment: input.environment, fileHash, overrides, selection, rows: parsed.rows, drafts: parsed.drafts }));
  return { ...parsed, originalRows: original.rows, overrides, selection, excludedCount: selection.excludedRows.length, fileHash, binding };
}
function draftHash(draft: InvoiceEditableDraft) {
  const { row, ...data } = draft;
  void row;
  return hash(JSON.stringify(data));
}
function matchesSource(source: typeof excelInvoiceRows.$inferSelect, row: NormalizedInvoiceRow, edited: boolean) {
  // JSONB can reorder keys; retain the legacy hash only for matching the original source.
  return isDeepStrictEqual(invoiceContent(source.data), invoiceContent(row)) || (!edited && source.contentHash === invoiceContentHash(row));
}
function normalizedName(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").sort().join(" ");
}

export async function previewInvoiceImport(db: Db, input: InvoiceImportInput, options?: PreviewLookupOptions) {
  const [client] = await db.select().from(clients).where(eq(clients.id, input.clientId));
  if (!client) throw new InvoiceImportError(404, "Empresa inexistente.");
  let parsed = parseForClient(input, client);
  const existing = await db.select({ source: excelInvoiceRows, invoiceType: invoices.cbteTipo, status: invoices.status }).from(excelInvoiceRows)
    .leftJoin(invoices, eq(invoices.excelRowId, excelInvoiceRows.id))
    .where(eq(excelInvoiceRows.clientId, input.clientId));
  const byReference = new Map(existing.map(entry => [entry.source.externalReference, entry]));
  const recipients = new Map<number, string>();
  for (const draft of parsed.drafts ?? []) {
    if (draft.recipientMode !== "identified" || parsed.selection.excludedRows.includes(draft.row) ||
        byReference.has(draft.externalReference)) continue;
    const cuit = draft.recipientCuit.replace(/[ -]/g, "");
    if (isValidCuit(cuit)) recipients.set(draft.row, cuit);
  }
  const evidence = await lookupExcelRecipients(db, [...recipients.values()], input.environment, options && {
    ...options, scope: hash(JSON.stringify([input.clientId, parsed.fileHash, options.scope])),
  });
  const edits = new Map(parsed.overrides.rows.map(edit => [edit.row, edit.fields]));
  const filled: number[] = [];
  for (const draft of parsed.drafts ?? []) {
    const name = evidence.get(recipients.get(draft.row) ?? "")?.name;
    if (name && !draft.recipientName.trim()) {
      edits.set(draft.row, { ...edits.get(draft.row), recipientName: name });
      filled.push(draft.row);
    }
  }
  if (filled.length) {
    const overrides = { version: INVOICE_EDIT_VERSION, rows: [...edits].map(([row, fields]) => ({ row, fields })) };
    parsed = parseForClient({ ...input, overrides }, client);
  }
  const editedRows = new Set(edits.keys());
  const expectedConditions: Record<string, VerifiedRecipientCondition> = {};
  const registry: Record<number, { name?: string; mismatch: boolean; problem?: string }> = {};
  for (const draft of parsed.drafts ?? []) {
    const cuit = recipients.get(draft.row);
    if (!cuit) continue;
    const report = evidence.get(cuit);
    if (!report) continue;
    const mismatch = !!report.name && normalizedName(report.name) !== normalizedName(draft.recipientName);
    registry[draft.row] = { name: report.name, mismatch, problem: report.problem };
    if (report.condition) expectedConditions[cuit] = report.condition;
  }
  const dateIssues: InvoiceImportIssue[] = [];
  const now = new Date();
  for (const draft of parsed.drafts ?? []) {
    if (parsed.selection.excludedRows.includes(draft.row) || byReference.has(draft.externalReference) ||
        parsed.errors.some(error => error.row === draft.row && error.column === "B")) continue;
    try { assertArcaDateWindow(draft.date, now); }
    catch (error) {
      if (!(error instanceof ComprobanteEmissionError)) throw error;
      dateIssues.push({ row: draft.row, column: "B", header: "Fecha fiscal", field: "date", code: "INVALID_VALUE", message: "Usá la fecha de hoy o una de los cinco días anteriores." });
    }
  }
  const rows = parsed.rows.map(row => {
    const previous = byReference.get(row.externalReference);
    if (previous) {
      return matchesSource(previous.source, row, editedRows.has(row.row))
        ? { ...row, disposition: "matched" as const, invoiceType: previous.invoiceType, emitted: previous.status === "EMITTED" }
        : { ...row, disposition: "conflict" as const, invoiceType: null };
    }
    const condition = row.recipientMode === "identified" ? expectedConditions[row.recipientCuit] : "consumidorFinal";
    const invoiceType = !condition && client.condicionIva === "ri"
      ? null
      : cbteTipo(client.condicionIva, condition ?? "consumidorFinal").cbteTipo;
    return { ...row, disposition: "new" as const, invoiceType };
  });
  const simulation = !readEmissionsEnabled() && !parsed.errors.length && !dateIssues.length && client.condicionIva !== "consumidorFinal"
    ? simulateExcelBatch({ ...client, condicionIva: client.condicionIva }, input.environment, rows, expectedConditions)
    : null;
  const binding = previewBinding(parsed.binding, expectedConditions);
  const pilot = simulation && input.environment === "production" && client.condicionIva !== "consumidorFinal"
    ? pilotPreview({ ...client, condicionIva: client.condicionIva }, rows, expectedConditions, registry, simulation, binding)
    : null;
  return { ...parsed, rows, simulation, pilot, registry, filled, dateIssues, expectedConditions, binding };
}
export async function confirmInvoiceImport(db: Db, input: InvoiceImportConfirmation, dependencies: InvoiceImportApprovalDependencies) {
  const [previewClient] = await db.select().from(clients).where(eq(clients.id, input.clientId));
  if (!previewClient) throw new InvoiceImportError(404, "Empresa inexistente.");
  const preflight = parseForClient(input, previewClient);
  const expected = input.expectedConditions ?? {};
  if (input.binding !== previewBinding(preflight.binding, expected)) throw new InvoiceImportError(409, "El archivo, la empresa o la configuración cambió. Genere una nueva vista previa.");
  if (preflight.originalDrafts?.length === preflight.excludedCount) throw new InvoiceImportError(422, "Seleccione al menos una fila para importar. No se importó ninguna fila.");
  // Resolve before taking any database locks. The browser only supplies the
  // expected condition, never the evidence used to approve an invoice.
  const cuits = preflight.rows.filter(row => row.recipientMode === "identified" && isVerifiedRecipientCondition(expected[row.recipientCuit]))
    .map(row => row.recipientCuit);
  const verified = new Map<string, VerifiedRecipientCondition>();
  if (cuits.length && input.environment !== "production" && !preflight.errors.length) {
    const [receipt] = await db.select({ id: invoiceImportReceipts.id }).from(invoiceImportReceipts)
      .where(and(eq(invoiceImportReceipts.clientId, input.clientId), eq(invoiceImportReceipts.binding, preflight.binding)));
    if (!receipt) {
      const current = await lookupExcelRecipients(db, cuits, input.environment);
      for (const [cuit, report] of current) {
        if (report.condition && report.condition === expected[cuit]) verified.set(cuit, report.condition);
      }
    }
  }
  return db.transaction(async tx => {
    const [client] = await tx.select().from(clients).where(eq(clients.id, input.clientId)).for("update");
    if (!client) throw new InvoiceImportError(404, "Empresa inexistente.");
    const parsed = parseForClient(input, client);
    if (input.binding !== previewBinding(parsed.binding, expected)) throw new InvoiceImportError(409, "El archivo, la empresa o la configuración cambió. Genere una nueva vista previa.");
    if (parsed.errors.length || !parsed.rows.length) throw new InvoiceImportError(422, "Corrija todos los errores del archivo antes de importar. No se importó ninguna fila.", parsed.errors);
    const pilot = input.environment === "production";
    const batchPilot = pilot && batchReviewEnabled(process.env);
    if (batchPilot && (parsed.rows.length > pilotCaps.maxInvoices ||
        parsed.rows.some(row => !Number.isSafeInteger(row.totalCentavos) || row.totalCentavos <= 0 ||
          row.totalCentavos > pilotCaps.maxInvoiceCents) ||
        parsed.rows.reduce((sum, row) => sum + row.totalCentavos, 0) > pilotCaps.maxBatchCents)) {
      throw new InvoiceImportError(422, "El lote supera los límites del piloto. Revisá la cantidad y los importes.");
    }
    const [candidate] = parsed.rows;
    if (pilot && !batchPilot && (parsed.rows.length !== 1 || candidate?.concept !== 2 || candidate.recipientMode !== "consumer_final" || client.condicionIva !== "monotributista")) {
      throw new InvoiceImportError(422, "En producción, importe una sola Factura C de servicios a consumidor final, con un emisor monotributista.");
    }
    const [previous] = await tx.select().from(invoiceImportReceipts).where(and(eq(invoiceImportReceipts.clientId, client.id), eq(invoiceImportReceipts.binding, parsed.binding)));
    if (previous) {
      const existing = await tx.select({ id: invoices.id, status: invoices.status }).from(excelInvoiceRows)
        .innerJoin(invoices, eq(invoices.excelRowId, excelInvoiceRows.id)).where(eq(excelInvoiceRows.receiptId, previous.id));
      return { receipt: previous, repeated: true, approvedCount: 0, reviewedCount: 0,
        hasReviewed: existing.some(invoice => invoice.status === "REVIEWED"), pilotInvoiceId: pilot && !batchPilot ? existing[0]?.id : undefined };
    }
    const existing = await tx.select().from(excelInvoiceRows).where(eq(excelInvoiceRows.clientId, client.id));
    const byReference = new Map(existing.map(source => [source.externalReference, source]));
    const editedRows = new Set(parsed.overrides.rows.map(edit => edit.row));
    const newRows: NormalizedInvoiceRow[] = [];
    const matched: typeof excelInvoiceRows.$inferSelect[] = [];
    for (const row of parsed.rows) {
      const source = byReference.get(row.externalReference);
      if (!source) newRows.push(row);
      else if (!matchesSource(source, row, editedRows.has(row.row))) throw new InvoiceImportError(409, `La referencia ${row.externalReference} ya pertenece a una venta con otros datos. No se importó ninguna fila.`);
      else matched.push(source);
    }
    if (pilot && matched.length) throw new InvoiceImportError(409, "La referencia ya fue importada. Revisá el comprobante original.");
    const batch = newRows.length ? await selectUploadBatch(tx, client.id, {}) : { id: matched[0]!.batchId };
    const [receipt] = await tx.insert(invoiceImportReceipts).values({ clientId: client.id, batchId: batch.id, fileName: input.fileName.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 200) || "facturas.xlsx", fileHash: parsed.fileHash, binding: parsed.binding, newCount: newRows.length, matchedCount: matched.length }).returning();
    if (!receipt) throw new Error("Invoice import receipt missing");
    const requiresReview = (row: NormalizedInvoiceRow) => pilot || (row.recipientMode === "identified" && !verified.has(row.recipientCuit));
    const clock = dependencies.clock ?? (() => new Date());
    const gateway = newRows.some(row => !requiresReview(row)) ? await dependencies.gateway() : null;
    let pilotInvoiceId: string | undefined;
    let reviewedCount = 0;
    for (const data of newRows) {
      const review = requiresReview(data);
      if (review) {
        let message: string | undefined;
        if (!Number.isInteger(client.ptoVta) || client.ptoVta < 1 || client.ptoVta > 99999) message = "El punto de venta del emisor no es válido.";
        try { assertArcaDateWindow(data.date, clock()); }
        catch (error) {
          if (!(error instanceof ComprobanteEmissionError)) throw error;
          message ??= error.message;
        }
        if (message) throw new InvoiceImportError(422, "No se importó ninguna fila. " + message, [{ row: data.row, column: null, header: "Revisión fiscal", field: "approval", code: "INVALID_VALUE", message }]);
      }
      const originalDraft = parsed.originalDrafts?.find(draft => draft.row === data.row);
      const original = parsed.originalRows.find(row => row.row === data.row);
      if (!originalDraft) throw new Error("Original draft missing");
      const provenance: NormalizedInvoiceRow = { ...(original ?? data), originalDraft };
      const [source] = await tx.insert(excelInvoiceRows).values({ clientId: client.id, batchId: batch.id, receiptId: receipt.id, externalReference: data.externalReference, contentHash: original ? invoiceContentHash(original) : draftHash(originalDraft), original: provenance, data }).returning();
      if (!source) throw new Error("Excel source missing");
      const [invoice] = await tx.insert(invoices).values({ clientId: client.id, excelRowId: source.id, status: review ? "REVIEWED" : "PENDING", importeTotalCentavos: data.totalCentavos }).returning();
      if (!invoice) throw new Error("Imported invoice missing");
      if (review) {
        reviewedCount++;
        if (pilot && !batchPilot) pilotInvoiceId = invoice.id;
        continue;
      }
      if (!gateway) throw new Error("Invoice approval context missing");
      try {
        const condition = verified.get(data.recipientCuit);
        await approveConfirmedExcelLocked(tx, gateway, invoice.id, clock, input.environment, condition ? {
          expected: condition,
          lookup: async (_, cuit) => verified.get(cuit) ?? "unresolved",
        } : undefined);
      } catch (error) {
        if (!(error instanceof InvoiceStateError)) throw error;
        const message = error.publicMessage ?? "No se pudo aprobar la fila. Revise los datos fiscales y la configuración del emisor.";
        throw new InvoiceImportError(422, "No se aprobó ni importó ninguna fila. " + message, [{ row: data.row, column: null, header: "Aprobación fiscal", field: "approval", code: "INVALID_VALUE", message }]);
      }
    }
    const matchedInBatch = matched.filter(row => row.batchId === batch.id).map(row => row.id);
    const [matchedReview] = matchedInBatch.length ? await tx.select({ id: invoices.id }).from(invoices)
      .where(and(eq(invoices.status, "REVIEWED"), inArray(invoices.excelRowId, matchedInBatch))).limit(1) : [];
    return { receipt, repeated: false, approvedCount: newRows.length - reviewedCount, reviewedCount,
      hasReviewed: reviewedCount > 0 || !!matchedReview, pilotInvoiceId };
  });
}
