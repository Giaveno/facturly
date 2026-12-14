import { matchesApprovalSnapshot, type ApprovalSnapshot } from "@/domain/approval-snapshot";
import { isValidCuit } from "@/domain/cuit";
import { isUuid } from "@/lib/uuid";
import { MAX_INVOICE_ROWS } from "@/lib/invoice-import/contract";

export interface ProductionBatchLimits {
  batchId: string;
  issuerCuit: string;
  pointOfSale: number;
  maxInvoices: number;
  maxInvoiceCents: number;
  maxBatchCents: number;
}

export interface ProductionBatchCandidate {
  invoiceId: string;
  batchId: string;
  status: string;
  storedApproval: ApprovalSnapshot | null;
  currentApproval: ApprovalSnapshot;
  receiptType: number;
  concept: number;
  currency: string;
  exchangeRate: number;
  totalCents: number;
}

type Rejection = "limits" | "environment" | "selection" | "approval" | "fiscal_scope" | "invoice_limit" | "batch_limit";
const positiveInteger = (n: number) => Number.isSafeInteger(n) && n > 0;
const uuid = (s: string) => s === s.toLowerCase() && isUuid(s);

/** Pure preflight for a future, explicitly authorized production batch.
 * Inputs must come from server-owned records. Passing is not issuance admission. */
export function checkProductionBatch(
  limits: ProductionBatchLimits | null,
  environment: string,
  batchId: string,
  persistedInvoiceIds: readonly string[],
  candidates: readonly ProductionBatchCandidate[],
): { ok: true; totalCents: number } | { ok: false; reason: Rejection } {
  if (!limits || !uuid(limits.batchId) || !/^\d{11}$/.test(limits.issuerCuit) || !isValidCuit(limits.issuerCuit)
    || !positiveInteger(limits.pointOfSale) || !positiveInteger(limits.maxInvoices) || limits.maxInvoices > MAX_INVOICE_ROWS
    || !positiveInteger(limits.maxInvoiceCents) || !positiveInteger(limits.maxBatchCents)
    || limits.maxInvoiceCents > limits.maxBatchCents) return { ok: false, reason: "limits" };
  if (environment !== "production") return { ok: false, reason: "environment" };
  if (batchId !== limits.batchId || !candidates.length || candidates.length !== persistedInvoiceIds.length) {
    return { ok: false, reason: "selection" };
  }
  if (candidates.length > limits.maxInvoices) return { ok: false, reason: "batch_limit" };
  const remaining = new Set(persistedInvoiceIds);
  if (remaining.size !== persistedInvoiceIds.length) return { ok: false, reason: "selection" };
  let totalCents = 0;
  for (const row of candidates) {
    if (row.batchId !== batchId || !uuid(row.invoiceId) || !remaining.delete(row.invoiceId)) return { ok: false, reason: "selection" };
    const approval = row.storedApproval;
    if (row.status !== "APPROVED" || !approval || !matchesApprovalSnapshot(row.currentApproval, approval)) {
      return { ok: false, reason: "approval" };
    }
    if (approval.environment !== "production") return { ok: false, reason: "environment" };
    if (approval.issuerCuit !== limits.issuerCuit || approval.ptoVta !== limits.pointOfSale
      || approval.issuerCondition !== "monotributista" || approval.recipientMode !== "consumer_final"
      || row.receiptType !== 11 || row.concept !== 1 || row.currency !== "PES" || row.exchangeRate !== 1
      || row.totalCents !== approval.amount) return { ok: false, reason: "fiscal_scope" };
    if (!positiveInteger(row.totalCents) || row.totalCents > limits.maxInvoiceCents) return { ok: false, reason: "invoice_limit" };
    // Check before adding to stay within safe integer cents.
    if (row.totalCents > limits.maxBatchCents - totalCents) return { ok: false, reason: "batch_limit" };
    totalCents += row.totalCents;
  }
  return { ok: true, totalCents };
}
