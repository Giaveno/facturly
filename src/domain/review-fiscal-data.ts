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

/** Shared by approval and its read-only preview; unresolved registry data stays null. */
export function buildReviewFiscalData(input: ReviewFiscalInput, condition: CondicionIVA | null) {
  const receptor = input.recipientMode === "consumer_final" ? "consumidorFinal" : condition;
  const type = receptor ? cbteTipo(input.issuerCondition, receptor).cbteTipo
    : ["exento", "monotributista"].includes(input.issuerCondition) ? 11 : null;
  const amounts = deriveAmounts(input.fields.amount, type ?? 6, input.taxRate);
  const rate = type === 11 ? 0 : input.taxRate;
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
    receptorDocTipo: input.recipientMode === "consumer_final" ? 99 : 80,
    receptorDocNro: input.recipientMode === "consumer_final" ? 0 : Number(input.cuit?.replace(/[ -]/g, "")),
    receptorRazonSocial: input.recipientMode === "consumer_final" ? "Consumidor Final" : input.fields.name,
    condicionIvaReceptorId: receptor ? ({ ri: 1, exento: 4, consumidorFinal: 5, monotributista: 6 } as const)[receptor] : null,
    taxRate: type === 11 ? null : input.taxRate,
    amounts,
  };
}
