import { validateComprobante, type EmisorIvaCondition } from "@/domain/comprobantes";
import type { buildReviewFiscalData } from "@/domain/review-fiscal-data";

export type Issuer = { cuit: string; condicionIva: EmisorIvaCondition; ptoVta: number };

export function validatedExcelDraft(client: Issuer, fiscal: ReturnType<typeof buildReviewFiscalData>,
  date: string, environment: "homologacion" | "production") {
  const { amounts } = fiscal;
  return validateComprobante({
    emisorCuit: client.cuit,
    emisorCondicionIva: client.condicionIva,
    ambiente: environment === "production" ? "produccion" : "homologacion",
    ptoVta: client.ptoVta,
    cbteTipo: fiscal.cbteTipo ?? 0,
    concepto: fiscal.concepto,
    fecha: date,
    serviceFrom: fiscal.serviceFrom,
    serviceTo: fiscal.serviceTo,
    paymentDue: fiscal.paymentDue,
    docTipo: fiscal.receptorDocTipo,
    docNro: String(fiscal.receptorDocNro),
    condicionIvaReceptor: fiscal.condicionIvaReceptorId ?? 0,
    importeNetoCentavos: amounts.net,
    importeIvaCentavos: amounts.iva,
    importeTotalCentavos: amounts.total,
    importeExentoCentavos: 0,
    importeTributosCentavos: 0,
    items: fiscal.items ?? [],
  });
}
