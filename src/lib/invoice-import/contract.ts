import type { EmisorIvaCondition } from "@/domain/comprobantes";
import type { RecipientMode } from "@/domain/receipt";

export const INVOICE_TEMPLATE_VERSION = "facturly-invoices-v1";
export const INVOICE_SHEET_NAME = "Facturas";
export const INVOICE_HEADERS = [
  "Referencia externa", "Fecha", "Modo de destinatario", "Nombre del destinatario", "CUIT del destinatario",
  "Descripción", "Concepto", "Cantidad", "Precio unitario", "Total", "Alícuota IVA",
  "Servicio desde", "Servicio hasta", "Vencimiento de pago",
];
export const MAX_INVOICE_ROWS = 1000;
export const INVOICE_EDIT_VERSION = 1;
export const MAX_OVERRIDE_BYTES = 1024 * 1024;
export type EditableInvoiceField = "date" | "recipientMode" | "recipientName" | "recipientCuit" | "description" | "concept" | "quantity" | "unitPrice" | "total" | "taxRate" | "serviceFrom" | "serviceTo" | "paymentDue";
export const EDITABLE_FIELDS: readonly EditableInvoiceField[] = ["date", "recipientMode", "recipientName", "recipientCuit", "description", "concept", "quantity", "unitPrice", "total", "taxRate", "serviceFrom", "serviceTo", "paymentDue"];
export type InvoiceDraftFields = Record<EditableInvoiceField, string>;
export interface InvoiceEditableDraft extends InvoiceDraftFields { row: number; externalReference: string }
export interface InvoiceRowOverride { row: number; fields: Partial<InvoiceDraftFields> }
export interface InvoiceOverrides { version: 1; rows: InvoiceRowOverride[] }
export const INVOICE_SELECTION_VERSION = 1;
export const MAX_SELECTION_BYTES = 16 * 1024;
export interface InvoiceSelection { version: 1; excludedRows: number[] }
export interface InvoiceParseInput { bytes: Uint8Array; issuerCondition: EmisorIvaCondition; overrides?: unknown; selection?: unknown }
export interface NormalizedInvoiceRow {
  row: number;
  originalDraft?: InvoiceEditableDraft;
  externalReference: string;
  date: string;
  recipientMode: RecipientMode;
  recipientName: string;
  recipientCuit: string;
  description: string;
  concept: 1 | 2 | 3;
  serviceFrom?: string;
  serviceTo?: string;
  paymentDue?: string;
  quantity: string;
  unitPriceCentavos: number;
  totalCentavos: number;
  taxRate: number | null;
}
export type InvoiceImportErrorCode = "UNSAFE_ZIP" | "FILE_LIMIT" | "SHEET_LIMIT" | "UNSUPPORTED_FORMAT" | "FORMULA" | "INVALID_TEMPLATE" | "INVALID_HEADERS" | "INVALID_VALUE" | "DUPLICATE_REFERENCE" | "UNSUPPORTED_CONCEPT" | "TOTAL_MISMATCH";
export interface InvoiceImportIssue {
  field?: EditableInvoiceField | "externalReference" | "approval";
  row: number | null;
  column: string | null;
  header: string | null;
  code: InvoiceImportErrorCode;
  message: string;
}
export interface InvoiceParseResult {
  templateVersion: string | null;
  rows: NormalizedInvoiceRow[];
  drafts?: InvoiceEditableDraft[];
  originalDrafts?: InvoiceEditableDraft[];
  selection?: InvoiceSelection;
  excludedCount?: number;
  errors: InvoiceImportIssue[];
}
