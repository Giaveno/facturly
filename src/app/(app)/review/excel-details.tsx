import React from "react";
import { AppSelect } from "@/components/ui/app-select";
import { formatCentavos } from "@/domain/money";
import type { ExcelSource } from "@/lib/invoice-import/source";
import type { ReviewDraft } from "./draft-cache";

export const conceptLabel = (concept: number) => concept === 2 ? "Servicios (2)" : concept === 3 ? "Productos y servicios (3)" : "Productos (1)";
export function ExcelProvenance({ source }: { source: ExcelSource }) {
  return <section className="receipt-viewer p-6" aria-label="Origen Excel"><h3>Origen: Excel</h3><dl className="space-y-3"><div><dt>Archivo</dt><dd className="break-all">{source.fileName}</dd></div><div><dt>Fila {source.fileRow}</dt><dd>Referencia: {source.externalReference}</dd></div><div><dt>Revisión de datos</dt><dd>{source.revision}</dd></div></dl><p className="source-note">Datos de la plantilla. No hay imagen ni extracción OCR.</p></section>;
}
export default function ExcelDetails({ source, draft, editing, disabled, update }: { source: ExcelSource; draft: ReviewDraft; editing: boolean; disabled: boolean; update: (key: keyof ReviewDraft, value: string) => void }) {
  const data = source.data;
  const concept = editing ? Number(draft.concept ?? data.concept) : data.concept;
  const fields: { key: keyof ReviewDraft; label: string; value: string; type?: string }[] = [
    { key: "description", label: "Descripción del ítem", value: data.description },
    { key: "quantity", label: "Cantidad", value: data.quantity },
    { key: "unitPrice", label: "Precio unitario (ARS, IVA incluido)", value: formatCentavos(data.unitPriceCentavos) },
  ];
  if (concept !== 1) fields.push(
    { key: "serviceFrom", label: "Servicio desde", value: data.serviceFrom ?? "", type: "date" },
    { key: "serviceTo", label: "Servicio hasta", value: data.serviceTo ?? "", type: "date" },
    { key: "paymentDue", label: "Vencimiento de pago", value: data.paymentDue ?? "", type: "date" },
  );
  return <section aria-label="Ítem de la factura Excel"><h3>Ítem de la factura</h3><div className="field"><label className="field-label" htmlFor="excel-concept">Concepto</label>{editing ? <AppSelect id="excel-concept" value={draft.concept ?? String(data.concept)} disabled={disabled} onValueChange={value => update("concept", value)} options={[{ value: "1", label: "Productos (1)" }, { value: "2", label: "Servicios (2)" }, { value: "3", label: "Productos y servicios (3)" }]} /> : <p>{conceptLabel(data.concept)}</p>}</div><div className="detail-fields">{fields.map(field => <div className="field" key={field.key}><label className="field-label" htmlFor={`excel-${field.key}`}>{field.label}</label>{editing ? <input id={`excel-${field.key}`} type={field.type ?? "text"} value={draft[field.key] ?? field.value} disabled={disabled} onChange={event => update(field.key, event.target.value)} /> : <div className="read-value break-words">{field.value}</div>}</div>)}</div><p className="source-note">La fecha del archivo es la fecha fiscal solicitada. Cantidad × precio unitario debe coincidir exactamente con el total, sin redondeos. Guardar exige confirmar nuevamente la revisión.</p></section>;
}
