import { createApprovalSnapshot } from "@/domain/approval-snapshot";
import { buildReviewFiscalData } from "@/domain/review-fiscal-data";
import type { Db } from "@/lib/db/types";
import { checkProductionBatch, pilotCaps, type ProductionBatchCandidate } from "./production-batch-preflight";
import { selectedBatchBinding } from "./batch-pilot-config";

const conditions = { 1: "ri", 4: "exento", 5: "consumidorFinal", 6: "monotributista" } as const;
const invalid = () => new Error("Cambió la selección o la aprobación fiscal del lote. Volvé a revisar el lote completo.");

const verified = new WeakMap<ProductionBatchCandidate, string>();
export function isVerifiedCandidate(candidate: ProductionBatchCandidate, binding: string) {
  return verified.get(candidate) === JSON.stringify([binding, candidate]);
}

export async function verifyPilotBatch(db: Db, env: Record<string, string | undefined>,
  scope: string, ids: readonly string[], binding: string) {
  if (!scope.startsWith("batch:") || selectedBatchBinding(env) !== binding ||
      !ids.length || ids.length > pilotCaps.maxInvoices) throw invalid();
  const batchId = scope.slice(6);
  const { loadInvoiceContext } = await import("@/lib/review/workflow");
  const { batchEmissionRows, summarizeBatch } = await import("./batch-summary");
  const rows = await batchEmissionRows(db, batchId);
  // Keep completed rows in the original authorization and budget on retries.
  if (rows.length !== ids.length || rows.some(row => row.status !== "APPROVED" || !row.invoiceId)) throw invalid();
  const summary = summarizeBatch(rows.map(row => ({ ...row, fiscalState: null })));
  if (!summary.amounts || summary.binding !== binding || !summary.issuerCuit || !summary.pointOfSale) throw invalid();
  const candidates: ProductionBatchCandidate[] = [];
  for (const record of rows) {
    const { invoice, row, client } = await loadInvoiceContext(db, record.invoiceId!);
    if (!row.source || !invoice.excelRowId || invoice.clientId !== client.id ||
        JSON.stringify(record.snapshot) !== JSON.stringify(invoice.approvalSnapshot) ||
        invoice.condicionIvaReceptorId !== record.recipient || invoice.cbteTipo !== record.type ||
        invoice.importeTotalCentavos !== record.total || invoice.importeNetoCentavos !== record.net ||
        invoice.importeIvaCentavos !== record.tax) throw invalid();
    const recipient = conditions[invoice.condicionIvaReceptorId as keyof typeof conditions];
    if (!recipient) throw invalid();
    const fiscal = buildReviewFiscalData({ ...row, issuerCondition: client.condicionIva }, recipient);
    if (fiscal.condicionIvaReceptorId !== invoice.condicionIvaReceptorId ||
        fiscal.receptorDocTipo !== invoice.receptorDocTipo || fiscal.receptorDocNro !== invoice.receptorDocNro ||
        fiscal.amounts.net !== record.net || fiscal.amounts.iva !== record.tax ||
        invoice.fechaEmision !== row.fields.date || invoice.taxRate !== fiscal.taxRate) throw invalid();
    candidates.push({
      batchId, invoiceId: invoice.id, status: invoice.status, storedApproval: invoice.approvalSnapshot,
      currentApproval: createApprovalSnapshot(row, client, "production"), verifiedRecipient: recipient,
      receiptType: record.type ?? 0, totalCents: record.total ?? 0, concept: fiscal.concepto,
      currency: invoice.moneda ?? "", exchangeRate: invoice.cotizacion ?? 0,
      serviceFrom: fiscal.serviceFrom, serviceTo: fiscal.serviceTo, paymentDue: fiscal.paymentDue,
    });
  }
  const result = checkProductionBatch({ ...pilotCaps, batchId, issuerCuit: summary.issuerCuit,
    pointOfSale: summary.pointOfSale }, env.ARCA_ENV ?? "", batchId, ids, candidates);
  if (!result.ok || result.totalCents !== summary.amounts.total) throw invalid();
  for (const candidate of candidates) verified.set(candidate, JSON.stringify([binding, candidate]));
  return candidates;
}
