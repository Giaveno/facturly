import { matchesApprovalSnapshot, type ApprovalSnapshot } from "@/domain/approval-snapshot";
import { isValidCuit } from "@/domain/cuit";
import { isUuid } from "@/lib/uuid";
import { cbteTipo, type CondicionIVA } from "@/domain/policy";
import { serviceDateIssues } from "@/domain/comprobantes";
import { SUPPORTED_TAX_RATES } from "@/domain/receipt";
import { isVerifiedRecipientCondition } from "@/domain/review-fiscal-data";

// Ceilings for rehearsal only. This module never grants issuance permission.
export const pilotCaps = Object.freeze({
  maxInvoices: 10, maxInvoiceCents: 10_000_000, maxBatchCents: 50_000_000,
});

export function matchesPilotType(issuer: CondicionIVA, recipient: CondicionIVA | undefined, type: number, rate: number | null) {
  if (!["ri", "monotributista", "exento"].includes(issuer) ||
      !(recipient === "consumidorFinal" || isVerifiedRecipientCondition(recipient))) return false;
  return cbteTipo(issuer, recipient).cbteTipo === type &&
    (type === 11 ? rate === null : SUPPORTED_TAX_RATES.some(value => value === rate));
}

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
  verifiedRecipient?: CondicionIVA;
  serviceFrom?: string;
  serviceTo?: string;
  paymentDue?: string;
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
    || !positiveInteger(limits.pointOfSale) || limits.pointOfSale > 99999 || !positiveInteger(limits.maxInvoices) || limits.maxInvoices > pilotCaps.maxInvoices
    || !positiveInteger(limits.maxInvoiceCents) || !positiveInteger(limits.maxBatchCents)
    || limits.maxInvoiceCents > pilotCaps.maxInvoiceCents || limits.maxBatchCents > pilotCaps.maxBatchCents
    || limits.maxInvoiceCents > limits.maxBatchCents) return { ok: false, reason: "limits" };
  if (environment !== "production") return { ok: false, reason: "environment" };
  if (batchId !== limits.batchId || !candidates.length || candidates.length !== persistedInvoiceIds.length) {
    return { ok: false, reason: "selection" };
  }
  if (candidates.length > limits.maxInvoices) return { ok: false, reason: "batch_limit" };
  const remaining = new Set(persistedInvoiceIds);
  if (remaining.size !== persistedInvoiceIds.length) return { ok: false, reason: "selection" };
  const origins = new Set<string>();
  let totalCents = 0;
  for (const row of candidates) {
    if (row.batchId !== batchId || !uuid(row.invoiceId) || !remaining.delete(row.invoiceId)) return { ok: false, reason: "selection" };
    const approval = row.storedApproval;
    if (row.status !== "APPROVED" || !approval || !matchesApprovalSnapshot(row.currentApproval, approval)) {
      return { ok: false, reason: "approval" };
    }
    if (approval.environment !== "production") return { ok: false, reason: "environment" };
    if (!uuid(approval.rowId) || origins.has(approval.rowId)) return { ok: false, reason: "selection" };
    origins.add(approval.rowId);
    const anonymous = approval.recipientMode === "consumer_final";
    const recipient = anonymous ? "consumidorFinal" : row.verifiedRecipient;
    if (approval.issuerCuit !== limits.issuerCuit || approval.ptoVta !== limits.pointOfSale
      || approval.issuerCondition !== candidates[0]?.storedApproval?.issuerCondition
      || (anonymous ? approval.cuit !== "" || (row.verifiedRecipient !== undefined && row.verifiedRecipient !== "consumidorFinal")
        : approval.recipientMode !== "identified" || !isValidCuit(approval.cuit) || !isVerifiedRecipientCondition(recipient))
      || !matchesPilotType(approval.issuerCondition, recipient, row.receiptType, approval.taxRate)
      || ![1, 2, 3].includes(row.concept)
      || serviceDateIssues(row.concept, approval.date, row.serviceFrom, row.serviceTo, row.paymentDue).length
      || row.currency !== "PES" || row.exchangeRate !== 1
      || row.totalCents !== approval.amount) return { ok: false, reason: "fiscal_scope" };
    if (!positiveInteger(row.totalCents) || row.totalCents > limits.maxInvoiceCents) return { ok: false, reason: "invoice_limit" };
    // Check before adding to stay within safe integer cents.
    if (row.totalCents > limits.maxBatchCents - totalCents) return { ok: false, reason: "batch_limit" };
    totalCents += row.totalCents;
  }
  return { ok: true, totalCents };
}
