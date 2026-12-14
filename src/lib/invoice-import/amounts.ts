import { formatCentavos, parseToCentavos } from "@/domain/money";

export function parseInvoiceAmount(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "number" && (!Number.isFinite(value) || value >= 10000000000000)) return null;
  try {
    const cents = parseToCentavos(String(value));
    return cents > 0 ? cents : null;
  } catch {
    return null;
  }
}

export function parseInvoiceQuantity(value: unknown): { normalized: string; thousandths: bigint } | null {
  const raw = value === undefined || value === "" ? "1" : typeof value === "number" || typeof value === "string" ? String(value) : "";
  if (!/^\d{1,15}(?:\.\d{1,3})?$/.test(raw)) return null;
  const [whole = "", fraction = ""] = raw.split(".");
  const thousandths = BigInt(whole) * BigInt(1000) + BigInt(fraction.padEnd(3, "0"));
  if (thousandths <= BigInt(0)) return null;
  const trimmed = fraction.replace(/0+$/, "");
  return { normalized: `${BigInt(whole)}${trimmed ? `.${trimmed}` : ""}`, thousandths };
}

export function calculateInvoiceTotal(quantity: string, unitPrice: string): string | null {
  const parsedQuantity = parseInvoiceQuantity(quantity);
  const priceCentavos = parseInvoiceAmount(unitPrice);
  if (!parsedQuantity || priceCentavos === null) return null;

  const thousandthsPerUnit = BigInt(1000);
  const scaledTotal = parsedQuantity.thousandths * BigInt(priceCentavos);
  if (scaledTotal % thousandthsPerUnit !== BigInt(0)) return null;

  const centavos = Number(scaledTotal / thousandthsPerUnit);
  return Number.isSafeInteger(centavos) ? formatCentavos(centavos) : null;
}
