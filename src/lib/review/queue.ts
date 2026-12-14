export type ReviewQueue = "pending" | "reviewed" | "ready" | "processing" | "problems" | "rejected" | "history";
export const reviewQueues: ReviewQueue[] = ["pending", "reviewed", "ready", "processing", "problems", "rejected", "history"];
export const canonicalInvoiceStatuses: Record<string, string> = { aprobado: "EMITTED", incierto: "EMIT_ERROR", rechazado: "EMIT_FAILED", pendiente: "EMITTING" };
export function projectInvoiceStatus(status: string, result?: string, requestState?: string, requestOutcome?: string): string {
  if (status === "EMITTED") return status;
  if (result && canonicalInvoiceStatuses[result]) return canonicalInvoiceStatuses[result];
  if (status === "APPROVED") {
    if (requestState === "queued") return "QUEUED";
    if (requestState === "processing") return "EMITTING";
    if (requestOutcome?.startsWith("failed_")) return requestOutcome === "failed_permanent" ? "EMIT_FAILED" : "EMIT_ERROR";
  }
  return status;
}
export function classifyReviewState(invoiceStatus: string, status: string, failed = false): ReviewQueue {
  if (invoiceStatus === "EMITTED") return "history";
  if (invoiceStatus === "REJECTED") return "rejected";
  if (["EMIT_ERROR", "EMIT_FAILED"].includes(invoiceStatus)) return "problems";
  if (invoiceStatus === "APPROVED") return "ready";
  if (["QUEUED", "EMITTING"].includes(invoiceStatus)) return "processing";
  if (!["PENDING", "REVIEWED"].includes(invoiceStatus) || failed || status === "FAILED") return "problems";
  if (status === "PENDING") return "processing";
  if (!["CONFIDENT", "BLOCKED", "CORRECTED"].includes(status)) return "problems";
  return invoiceStatus === "REVIEWED" ? "reviewed" : "pending";
}
export function emptyReviewCounts(): Record<ReviewQueue, number> {
  return { pending: 0, reviewed: 0, ready: 0, processing: 0, problems: 0, rejected: 0, history: 0 };
}
