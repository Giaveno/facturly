import { createHash } from "node:crypto";
import { isValidCuit } from "@/domain/cuit";
import type { VerifiedRecipientCondition } from "@/domain/review-fiscal-data";
import { matchesPilotType, pilotCaps } from "@/lib/emission/production-batch-preflight";
import type { NormalizedInvoiceRow } from "./contract";
import type { ExcelSimulation } from "./simulation";
import type { Issuer } from "./validated-draft";

type PreviewRow = NormalizedInvoiceRow & {
  disposition: "new" | "matched" | "conflict";
  invoiceType: number | null;
};

export function pilotPreview(
  issuer: Issuer & { razonSocial: string },
  rows: readonly PreviewRow[],
  conditions: Record<string, VerifiedRecipientCondition>,
  registry: Record<number, { mismatch: boolean; name?: string }>,
  simulation: ExcelSimulation,
  previewBinding: string,
) {
  const reasons: string[] = [];
  if (!isValidCuit(issuer.cuit) || !Number.isInteger(issuer.ptoVta) || issuer.ptoVta < 1 || issuer.ptoVta > 99999)
    reasons.push("Revisá el CUIT y el punto de venta del emisor.");
  if (rows.some(row => row.disposition !== "new")) reasons.push("Excluí las ventas ya registradas.");
  if (rows.some(row => registry[row.row]?.mismatch)) reasons.push("Revisá las diferencias de nombre con Padrón.");
  if (simulation.review.count || simulation.problems.length || rows.some(row =>
    !matchesPilotType(issuer.condicionIva, row.recipientMode === "consumer_final" ? "consumidorFinal" : conditions[row.recipientCuit],
      row.invoiceType ?? 0, row.taxRate))) reasons.push("Resolvé las filas con IVA pendiente o errores fiscales.");
  const sales = rows.filter(row => row.disposition === "new");
  if (!sales.length || sales.length > pilotCaps.maxInvoices) reasons.push("Revisá la cantidad de ventas nuevas.");
  const over = sales.filter(row => row.totalCentavos > pilotCaps.maxInvoiceCents);
  if (over.length) reasons.push("Superan el máximo individual las filas " + over.slice(0, 10).map(row => row.row).join(", ") +
    (over.length > 10 ? " y " + (over.length - 10) + " más." : "."));
  const totalCents = sales.reduce((sum, row) => sum + row.totalCentavos, 0);
  if (!Number.isSafeInteger(totalCents) || totalCents > pilotCaps.maxBatchCents) reasons.push("El importe supera el máximo por lote.");
  const scope = {
    environment: "production" as const, issuerName: issuer.razonSocial, issuerCuit: issuer.cuit,
    pointOfSale: issuer.ptoVta, count: sales.length, totalCents, limits: pilotCaps, groups: simulation.groups,
  };
  const binding = reasons.length ? null : createHash("sha256")
    .update(JSON.stringify(["pilot-preview-v1", previewBinding, registry, scope])).digest("hex");
  return { ...scope, binding, reasons };
}
export type PilotPreview = ReturnType<typeof pilotPreview>;

export function matchesPilotConfirmation(preview: PilotPreview | null, input: unknown): boolean {
  if (!preview?.binding || !input || typeof input !== "object" || Array.isArray(input)) return false;
  const check = input as Record<string, unknown>;
  return check.simulationOnly === true && check.checkedIssuer === true && check.checkedSales === true &&
    check.environment === preview.environment && check.binding === preview.binding &&
    check.issuerCuit === preview.issuerCuit && check.pointOfSale === preview.pointOfSale &&
    check.count === preview.count && check.totalCents === preview.totalCents;
}
