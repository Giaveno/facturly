import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/types";
import { clients, excelInvoiceRows, invoiceImportReceipts, invoices } from "@/lib/db/schema";
import { selectUploadBatch } from "@/lib/batches/batches";
import { parseInvoiceWorkbook } from "./parser";
import { INVOICE_EDIT_VERSION, type NormalizedInvoiceRow, type InvoiceEditableDraft } from "./contract";
import type { ArcaGateway } from "@/ports/arca-gateway";
import { approveConfirmedExcelLocked, InvoiceStateError, type Clock } from "@/lib/review/workflow";
import { validateInvoiceOverrides } from "./overrides";
import { validateInvoiceSelection } from "./selection";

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
export interface InvoiceImportConfirmation extends InvoiceImportInput { binding: string }
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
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
export async function previewInvoiceImport(db: Db, input: InvoiceImportInput) {
  const [client] = await db.select().from(clients).where(eq(clients.id, input.clientId));
  if (!client) throw new InvoiceImportError(404, "Empresa inexistente.");
  const parsed = parseForClient(input, client);
  const existing = await db.select().from(excelInvoiceRows).where(eq(excelInvoiceRows.clientId, input.clientId));
  const byReference = new Map(existing.map(source => [source.externalReference, source]));
  const editedRows = new Set(parsed.overrides.rows.map(edit => edit.row));
  const rows = parsed.rows.map(row => {
    const previous = byReference.get(row.externalReference);
    return { ...row, disposition: !previous ? "new" : matchesSource(previous, row, editedRows.has(row.row)) ? "matched" : "conflict" };
  });
  return { ...parsed, rows };
}
export async function confirmInvoiceImport(db: Db, input: InvoiceImportConfirmation, dependencies: InvoiceImportApprovalDependencies) {
  const [previewClient] = await db.select().from(clients).where(eq(clients.id, input.clientId));
  if (!previewClient) throw new InvoiceImportError(404, "Empresa inexistente.");
  const preflight = parseForClient(input, previewClient);
  if (input.binding !== preflight.binding) throw new InvoiceImportError(409, "El archivo, la empresa o la configuración cambió. Genere una nueva vista previa.");
  if (preflight.originalDrafts?.length === preflight.excludedCount) throw new InvoiceImportError(422, "Seleccione al menos una fila para importar. No se importó ninguna fila.");
  return db.transaction(async tx => {
    const [client] = await tx.select().from(clients).where(eq(clients.id, input.clientId)).for("update");
    if (!client) throw new InvoiceImportError(404, "Empresa inexistente.");
    const parsed = parseForClient(input, client);
    if (input.binding !== parsed.binding) throw new InvoiceImportError(409, "El archivo, la empresa o la configuración cambió. Genere una nueva vista previa.");
    if (parsed.errors.length || !parsed.rows.length) throw new InvoiceImportError(422, "Corrija todos los errores del archivo antes de importar. No se importó ninguna fila.", parsed.errors);
    const [previous] = await tx.select().from(invoiceImportReceipts).where(and(eq(invoiceImportReceipts.clientId, client.id), eq(invoiceImportReceipts.binding, parsed.binding)));
    if (previous) return { receipt: previous, repeated: true, approvedCount: 0 };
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
    const batch = newRows.length ? await selectUploadBatch(tx, client.id, {}) : { id: matched[0]!.batchId };
    const [receipt] = await tx.insert(invoiceImportReceipts).values({ clientId: client.id, batchId: batch.id, fileName: input.fileName.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 200) || "facturas.xlsx", fileHash: parsed.fileHash, binding: parsed.binding, newCount: newRows.length, matchedCount: matched.length }).returning();
    if (!receipt) throw new Error("Invoice import receipt missing");
    const gateway = newRows.length ? await dependencies.gateway() : null;
    for (const data of newRows) {
      const originalDraft = parsed.originalDrafts?.find(draft => draft.row === data.row);
      const original = parsed.originalRows.find(row => row.row === data.row);
      if (!originalDraft) throw new Error("Original draft missing");
      const provenance: NormalizedInvoiceRow = { ...(original ?? data), originalDraft };
      const [source] = await tx.insert(excelInvoiceRows).values({ clientId: client.id, batchId: batch.id, receiptId: receipt.id, externalReference: data.externalReference, contentHash: original ? invoiceContentHash(original) : draftHash(originalDraft), original: provenance, data }).returning();
      if (!source) throw new Error("Excel source missing");
      const [invoice] = await tx.insert(invoices).values({ clientId: client.id, excelRowId: source.id, status: "PENDING", importeTotalCentavos: data.totalCentavos }).returning();
      if (!invoice || !gateway) throw new Error("Invoice approval context missing");
      try {
        await approveConfirmedExcelLocked(tx, gateway, invoice.id, dependencies.clock ?? (() => new Date()), input.environment);
      } catch (error) {
        if (!(error instanceof InvoiceStateError)) throw error;
        const message = error.publicMessage ?? "No se pudo aprobar la fila. Revise los datos fiscales y la configuración del emisor.";
        throw new InvoiceImportError(422, "No se aprobó ni importó ninguna fila. " + message, [{ row: data.row, column: null, header: "Aprobación fiscal", field: "approval", code: "INVALID_VALUE", message }]);
      }
    }
    return { receipt, repeated: false, approvedCount: newRows.length };
  });
}
