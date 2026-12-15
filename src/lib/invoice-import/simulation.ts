import { ComprobanteValidationError } from "@/domain/comprobantes";
import { buildReviewFiscalData, type VerifiedRecipientCondition } from "@/domain/review-fiscal-data";
import { validatedExcelDraft, type Issuer } from "./validated-draft";
import type { NormalizedInvoiceRow } from "./contract";

function emptyGroup() {
  return { count: 0, net: 0, iva: 0, total: 0 };
}

// Read-only. No gateway, reservations, fiscal numbering or persistence.
export function simulateExcelBatch(
  issuer: Issuer,
  environment: "production" | "homologacion",
  rows: readonly (NormalizedInvoiceRow & { disposition: "new" | "matched" | "conflict" })[],
  conditions: Record<string, VerifiedRecipientCondition>,
) {
  const groups = { A: emptyGroup(), B: emptyGroup(), C: emptyGroup() };
  const ready = emptyGroup();
  const review = { count: 0, total: 0 };
  const problems: { row: number; reason: string }[] = [];
  let registered = 0;
  for (const data of rows) {
    if (data.disposition === "matched") { registered++; continue; }
    if (data.disposition === "conflict") return null;
    const condition = data.recipientMode === "identified" ? conditions[data.recipientCuit] : "consumidorFinal";
    if (!condition) {
      review.count++;
      review.total += data.totalCentavos;
      continue;
    }
    try {
      const fiscal = buildReviewFiscalData({
        issuerCondition: issuer.condicionIva, recipientMode: data.recipientMode,
        cuit: data.recipientCuit, taxRate: data.taxRate,
        fields: { name: data.recipientName, amount: data.totalCentavos },
        source: { kind: "excel", fileName: "", fileRow: data.row, externalReference: data.externalReference, revision: 0, data },
      }, condition);
      const draft = validatedExcelDraft(issuer, fiscal, data.date, environment);
      const group = draft.cbteTipo === 1 ? groups.A : draft.cbteTipo === 6 ? groups.B : groups.C;
      for (const entry of [group, ready]) {
        entry.count++;
        entry.net += fiscal.amounts.net;
        entry.iva += fiscal.amounts.iva;
        entry.total += fiscal.amounts.total;
      }
    } catch (error) {
      if (!(error instanceof ComprobanteValidationError)) throw error;
      problems.push({ row: data.row, reason: error.issues.join(". ") });
    }
  }
  if (!Number.isSafeInteger(ready.total + review.total)) return null;
  return { groups, ready, review, problems, registered };
}

export type ExcelSimulation = NonNullable<ReturnType<typeof simulateExcelBatch>>;
