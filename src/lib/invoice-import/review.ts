import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/types";
import { auditLog, excelInvoiceRows, invoices, issuedInvoices } from "@/lib/db/schema";
import { withInvoiceLock, withRowLock } from "@/lib/review/locks";
import { loadInvoiceContext } from "@/lib/review/workflow";
import { validateCorrections } from "@/domain/receipt";
import { upsertPayer } from "@/lib/db/payers";
import { formatCentavos } from "@/domain/money";
import { parseInvoiceWorkbook } from "./parser";
import { generateInvoiceTemplate } from "./template";
import { InvoiceImportError } from "./service";

function isRecord(input: unknown): input is Record<string, unknown> { return !!input && typeof input === "object" && !Array.isArray(input); }
export async function saveExcelCorrections(db: Db, invoiceId: string, input: unknown) {
  if (!isRecord(input) || !Number.isSafeInteger(input.revision)) throw new InvoiceImportError(400, "Se requiere la revisión observada de la fila Excel.");
  return withInvoiceLock(db, invoiceId, async tx => {
    const { invoice, row, client } = await loadInvoiceContext(tx, invoiceId);
    if (!row.source || !invoice.excelRowId) throw new InvoiceImportError(404, "Fila Excel inexistente.");
    if (!["PENDING", "REVIEWED"].includes(invoice.status) || row.source.revision !== input.revision) throw new InvoiceImportError(409, "La fila cambió o ya no admite correcciones. Actualice los datos.");
    if (client.condicionIva === "consumidorFinal") throw new InvoiceImportError(409, "El emisor no puede facturar.");
    const cell = (key: string): string | number => {
      const value = input[key];
      if (value === undefined || value === null) return "";
      if (typeof value !== "string" && typeof value !== "number") throw new InvoiceImportError(400, "Datos de fila inválidos.");
      return value;
    };
    const price = input.unitPriceCentavos;
    const total = input.totalCentavos;
    if (typeof price !== "number" || !Number.isSafeInteger(price) || price <= 0 || typeof total !== "number" || !Number.isSafeInteger(total) || total <= 0) throw new InvoiceImportError(400, "Los importes deben ser centavos enteros positivos.");
    const parsed = parseInvoiceWorkbook({ bytes: generateInvoiceTemplate([[row.source.externalReference, cell("date"), input.recipientMode === "consumer_final" ? "Consumidor final" : input.recipientMode === "identified" ? "Identificado" : "", cell("recipientName"), cell("recipientCuit"), cell("description"), cell("concept"), cell("quantity"), formatCentavos(price), formatCentavos(total), cell("taxRate"), cell("serviceFrom"), cell("serviceTo"), cell("paymentDue")]]), issuerCondition: client.condicionIva });
    if (parsed.errors.length || !parsed.rows[0]) throw new InvoiceImportError(400, parsed.errors.map(error => error.message).join(" "));
    const data = { ...parsed.rows[0], row: row.source.fileRow };
    validateCorrections({ name: data.recipientName, date: data.date, amount: data.totalCentavos, cuit: data.recipientCuit, recipientMode: data.recipientMode, taxRate: data.taxRate });
    if (data.recipientMode === "identified") await upsertPayer(tx, { name: data.recipientName, cuit: data.recipientCuit });
    await tx.update(excelInvoiceRows).set({ data, revision: row.source.revision + 1 }).where(eq(excelInvoiceRows.id, invoice.excelRowId));
    await tx.update(invoices).set({ status: "PENDING", approvalSnapshot: null, importeTotalCentavos: data.totalCentavos }).where(eq(invoices.id, invoiceId));
    await tx.insert(auditLog).values({ actor: "accountant", action: "excel.corrected", invoiceId, payload: { sourceId: row.id, before: row.source.data, after: data, revision: row.source.revision + 1 } });
    return { invoiceId, revision: row.source.revision + 1, invoiceStatus: "PENDING" };
  });
}
interface ExcelRemovalResult { deleted: boolean; cleanup: "complete" }
export async function deleteExcelRow(db: Db, rowId: string) {
  return withRowLock<ExcelRemovalResult>(db, rowId, async tx => {
    const [row] = await tx.select().from(excelInvoiceRows).where(eq(excelInvoiceRows.id, rowId));
    if (!row || row.deletedAt) return { deleted: false, cleanup: "complete" };
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.excelRowId, rowId)).for("update");
    if (!invoice || !["PENDING", "REVIEWED", "REJECTED"].includes(invoice.status)) throw new InvoiceImportError(409, "No se puede eliminar una fila aprobada o con actividad fiscal.");
    if ((await tx.select().from(issuedInvoices).where(eq(issuedInvoices.invoiceId, invoice.id))).length) throw new InvoiceImportError(409, "La fila tiene una reserva fiscal.");
    await tx.update(excelInvoiceRows).set({ deletedAt: new Date() }).where(eq(excelInvoiceRows.id, rowId));
    await tx.update(invoices).set({ status: "REJECTED", discardReason: "Fila Excel eliminada de la bandeja" }).where(eq(invoices.id, invoice.id));
    await tx.insert(auditLog).values({ actor: "accountant", action: "excel.deleted", invoiceId: invoice.id, payload: { sourceId: rowId, externalReference: row.externalReference } });
    return { deleted: true, cleanup: "complete" };
  });
}
