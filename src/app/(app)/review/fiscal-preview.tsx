import React from "react";
import type { ReviewInvoiceRow } from "@/lib/review/read-model";
import { conceptLabel } from "./excel-details";
import { buildReviewFiscalData, ivaConditionLabels, type VerifiedRecipientCondition } from "@/domain/review-fiscal-data";

const money = (value: number) => new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" }).format(value / 100);
const pending = "Pendiente de verificar en Padrón antes de aprobar";

/** Shows persisted review values, never unsaved client drafts or authentication data. */
export default function FiscalPreview({ row, environment, recipientCondition }: { row: ReviewInvoiceRow; environment: "production" | "homologacion"; recipientCondition?: VerifiedRecipientCondition }) {
  let fiscal: ReturnType<typeof buildReviewFiscalData>;
  try { fiscal = buildReviewFiscalData(row, recipientCondition ?? null); }
  catch { return <section aria-label="Detalle para facturar"><h3>Detalle para facturar</h3><p>Faltan datos fiscales válidos. Corrija el comprobante y confirme nuevamente la revisión.</p></section>; }
  const fields: Array<[string, string | number]> = [
    ["Ambiente", environment === "homologacion" ? "Homologación: sin validez fiscal" : "Producción"],
    ["Empresa emisora", row.razonSocial], ["CUIT emisor", row.issuerCuit], ["Condición IVA emisor", row.issuerCondition],
    ["Punto de venta (PtoVta)", row.ptoVta],
    ["Tipo de comprobante (CbteTipo)", fiscal.cbteTipo === 1 ? "Factura A (001)" : fiscal.cbteTipo === 6 ? "Factura B (006)" : fiscal.cbteTipo === 11 ? "Factura C (011)" : pending],
    ["Concepto", conceptLabel(fiscal.concepto)], ["Cantidad de comprobantes (CantReg)", 1],
    ["Número (CbteDesde / CbteHasta)", "Se reserva al emitir; todavía no está asignado"],
    ["Receptor (referencia local)", fiscal.receptorRazonSocial],
    ["Tipo de documento (DocTipo)", fiscal.receptorDocTipo], ["Número de documento (DocNro)", fiscal.receptorDocNro],
    ["Condición IVA receptor (CondicionIVAReceptorId)", recipientCondition ? `${ivaConditionLabels[recipientCondition]} (${fiscal.condicionIvaReceptorId})` : fiscal.condicionIvaReceptorId ?? pending],
    ["Fecha fiscal (CbteFch)", row.source?.data.date ?? "Día de la aprobación en Argentina; no la fecha de la imagen"],
    ["Vencimiento de pago (FchVtoPago)", fiscal.paymentDue ?? "No se envía para Productos (Concepto 1)"],
    ...(fiscal.concepto === 1 ? [] : [["Servicio desde", fiscal.serviceFrom ?? "Falta fecha"], ["Servicio hasta", fiscal.serviceTo ?? "Falta fecha"]] satisfies Array<[string, string | number]>),
    ["Moneda (MonId)", "PES"], ["Cotización (MonCotiz)", 1],
    ["Neto (ImpNeto)", money(fiscal.amounts.net)], ["IVA (ImpIVA)", money(fiscal.amounts.iva)],
    ["No gravado (ImpTotConc)", money(0)], ["Exento (ImpOpEx)", money(0)], ["Tributos (ImpTrib)", money(0)],
    ["Total (ImpTotal)", money(fiscal.amounts.total)],
    ["Alícuota IVA", row.issuerCondition !== "ri" ? "No corresponde: Factura C, sin IVA" : `${fiscal.taxRate}% · Id ${fiscal.taxRate === 10.5 ? 4 : fiscal.taxRate === 27 ? 6 : 5} · Base ${money(fiscal.amounts.net)} · Importe ${money(fiscal.amounts.iva)}`],
    ["Comprobantes asociados", "No se envían (factura nueva)"],
  ];
  return <section className="fiscal-preview" aria-label="Detalle para facturar"><h3>Detalle completo para facturar</h3>
    <p className="source-note">{recipientCondition ? `La clase surge de la condición del emisor (${ivaConditionLabels[row.issuerCondition]}) y la del destinatario (${ivaConditionLabels[recipientCondition]}), consultada en Padrón ARCA ${environment === "production" ? "Producción" : "Homologación"}.` : "Datos guardados que usará la emisión. Todavía no se consultó ARCA para mostrar este detalle."}</p>
    {fiscal.requiresLey27618Legend && <p>Factura A a monotributista. Lleva la leyenda de la Ley 27.618 sobre el cómputo del crédito fiscal.</p>}
    <dl>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {row.source ? <p className="source-note">Ítem: {row.source.data.description} · Cantidad {row.source.data.quantity} · Precio unitario {money(row.source.data.unitPriceCentavos)} · Total {money(row.source.data.totalCentavos)}. El detalle se conserva en la factura; WSFE recibe los importes globales y, para servicios, sus fechas explícitas.</p> : <p className="source-note">Ítems: este flujo OCR no extrae ni envía un detalle de productos a WSFE; envía los importes globales indicados. El nombre del receptor es una referencia local, no un campo enviado a WSFE. No se envían períodos de servicio, opcionales ni compradores adicionales.</p>}
  </section>;
}
