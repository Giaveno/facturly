import { and, eq } from "drizzle-orm";
import { fecaReqToSolicitar } from "@/adapters/arca/wsfe";
import type { ArcaEnvironment } from "@/adapters/arca/constants";
import { deriveAmounts } from "@/domain/amounts";
import { validateComprobante, type ComprobanteItem } from "@/domain/comprobantes";
import { fiscalDate } from "@/domain/fiscal-date";
import { debitNoteTypeFor } from "@/domain/policy";
import { clients, comprobantes } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { comprobanteToFecaReq } from "./comprobante-emission-service";
import { isUuid } from "@/lib/uuid";

export class DebitPreviewError extends Error {}

/** An adjustment is an additional gross amount, never a copy of the invoice total. */
export async function previewDebitNote(db: Db, environment: ArcaEnvironment, input: unknown, now = new Date()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new DebitPreviewError("Faltan datos del ajuste.");
  const fields = input as Record<string, unknown>;
  const { company, type, point, number, reason, amount, eventDate } = fields;
  if (Object.keys(fields).length !== 7 || typeof company !== "string" || !isUuid(company) ||
      (type !== 1 && type !== 6 && type !== 11) || typeof point !== "number" || !Number.isInteger(point) || point < 1 || point > 99999 ||
      typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > 99999999)
    throw new DebitPreviewError("Revisá la empresa, el tipo, el punto de venta y el número de factura.");
  if (typeof reason !== "string" || !reason.trim() || reason.length > 250 || typeof amount !== "string" ||
      !/^\d{1,12}([.,]\d{1,2})?$/.test(amount)) throw new DebitPreviewError("Ingresá el motivo y el importe adicional con hasta dos decimales.");
  const [whole, fraction = ""] = amount.split(/[.,]/);
  const total = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (total <= 0) throw new DebitPreviewError("El importe adicional debe ser positivo.");
  const date = fiscalDate(now);
  if (typeof eventDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || !Number.isFinite(Date.parse(eventDate)) ||
      new Date(eventDate).toISOString().slice(0, 10) !== eventDate || eventDate > date ||
      Date.parse(date) - Date.parse(eventDate) > 15 * 86400000)
    throw new DebitPreviewError("Revisá la fecha del hecho que originó el ajuste y el plazo de 15 días.");
  const ambiente = environment === "production" ? "produccion" : "homologacion";
  const [found] = await db.select({ original: comprobantes, name: clients.razonSocial })
    .from(comprobantes).innerJoin(clients, and(eq(clients.id, comprobantes.empresaId), eq(clients.cuit, comprobantes.emisorCuit)))
    .where(and(eq(comprobantes.empresaId, company), eq(comprobantes.ambiente, ambiente),
      eq(comprobantes.cbteTipo, type), eq(comprobantes.ptoVta, point), eq(comprobantes.cbteNro, number), eq(comprobantes.estado, "aprobado")));
  const original = found?.original;
  if (!found || !original?.cae || !original.caeVto || date < original.fecha)
    throw new DebitPreviewError("No se encontró una factura aprobada con esos datos en este ambiente.");
  const rates = new Set((original.items as ComprobanteItem[]).map(item => item.alicuota));
  const rate = [...rates][0];
  if (rates.size !== 1 || rate == null || (type === 11 ? rate !== 0 : ![10.5, 21, 27].includes(rate)) ||
      original.importeExentoCentavos || original.importeTributosCentavos)
    throw new DebitPreviewError("El ajuste requiere revisar manualmente las alícuotas, exenciones o tributos.");
  const cbteTipo = debitNoteTypeFor(type);
  const { net, iva } = deriveAmounts(total, cbteTipo, rate);
  const draft = validateComprobante({
    ambiente, emisorCuit: original.emisorCuit, emisorCondicionIva: original.emisorCondicionIva,
    cbteTipo, ptoVta: point, concepto: original.concepto, docTipo: original.docTipo, docNro: original.docNro,
    condicionIvaReceptor: original.condicionIvaReceptor, fecha: date, estado: "borrador",
    ...(original.concepto === 1 ? {} : { serviceFrom: original.serviceFrom ?? undefined, serviceTo: original.serviceTo ?? undefined,
      paymentDue: original.paymentDue && original.paymentDue > date ? original.paymentDue : date }),
    importeNetoCentavos: net, importeIvaCentavos: iva, importeTotalCentavos: total, importeTributosCentavos: 0, importeExentoCentavos: 0,
    items: [{ descripcion: reason.trim(), netoCentavos: net, ivaCentavos: iva, totalCentavos: total, tributosCentavos: 0, exentoCentavos: 0, alicuota: rate }],
  });
  // Validate serialization with a disposable number. Never reserve it or return it as a prediction.
  fecaReqToSolicitar(comprobanteToFecaReq({ ...draft, cbteNro: 1, serviceFrom: draft.serviceFrom ?? null,
    serviceTo: draft.serviceTo ?? null, paymentDue: draft.paymentDue ?? null }, { tipo: type, ptoVta: point, nro: number }));
  return { simulationOnly: true, environment, issuer: found.name, type: cbteTipo, date, eventDate, reason: reason.trim(),
    original: { type, point, number }, net, iva, total, rate, serviceFrom: draft.serviceFrom, serviceTo: draft.serviceTo, paymentDue: draft.paymentDue };
}
