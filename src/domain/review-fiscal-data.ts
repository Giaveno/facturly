import { deriveAmounts } from "./amounts";
import { cbteTipo, type CondicionIVA } from "./policy";
import type { ExcelSource } from "@/lib/invoice-import/source";
import type { ComprobanteItem } from "./comprobantes";
import type { RecipientMode } from "./receipt";

export interface ReviewFiscalInput {
  issuerCondition: CondicionIVA;
  recipientMode: RecipientMode;
  cuit: string | null;
  taxRate: number | null;
  fields: { name: string; amount: number };
  source?: ExcelSource;
}

export type VerifiedRecipientCondition = Exclude<CondicionIVA, "consumidorFinal">;
export const ivaConditionLabels: Record<CondicionIVA, string> = {
  ri: "Responsable inscripto", monotributista: "Monotributista", exento: "IVA exento", consumidorFinal: "Consumidor final",
};
export function isVerifiedRecipientCondition(value: unknown): value is VerifiedRecipientCondition {
  return value === "ri" || value === "monotributista" || value === "exento";
}

/** Shared by approval and its read-only preview; unresolved registry data stays null. */
export function buildReviewFiscalData(input: ReviewFiscalInput, condition: CondicionIVA | null) {
  const receptor = input.recipientMode === "consumer_final" ? "consumidorFinal" : condition;
  const decision = receptor ? cbteTipo(input.issuerCondition, receptor) : null;
  const type = decision?.cbteTipo ?? null;
  const amountsType = type ?? (input.issuerCondition === "ri" ? 6 : 11);
  const amounts = deriveAmounts(input.fields.amount, amountsType, input.taxRate);
  const rate = amountsType === 11 ? 0 : input.taxRate;
  const alicuota = rate === 0 || rate === 10.5 || rate === 21 || rate === 27 ? rate : 0;
  const data = input.source?.data;
  const item: ComprobanteItem | undefined = data ? { descripcion: data.description, cantidad: data.quantity, precioUnitarioCentavos: data.unitPriceCentavos, netoCentavos: amounts.net, ivaCentavos: amounts.iva, exentoCentavos: 0, tributosCentavos: 0, totalCentavos: amounts.total, alicuota } : undefined;
  return {
    concepto: data?.concept ?? 1,
    serviceFrom: data?.serviceFrom,
    serviceTo: data?.serviceTo,
    paymentDue: data?.paymentDue,
    items: item ? [item] : undefined,
    cbteTipo: type,
    requiresLey27618Legend: decision?.requiresLey27618Legend ?? false,
    receptorDocTipo: input.recipientMode === "consumer_final" ? 99 : 80,
    receptorDocNro: input.recipientMode === "consumer_final" ? 0 : Number(input.cuit?.replace(/[ -]/g, "")),
    receptorRazonSocial: input.recipientMode === "consumer_final" ? "Consumidor Final" : input.fields.name,
    condicionIvaReceptorId: receptor ? ({ ri: 1, exento: 4, consumidorFinal: 5, monotributista: 6 } as const)[receptor] : null,
    taxRate: amountsType === 11 ? null : input.taxRate,
    amounts,
  };
}
