import React from "react";
import type { PadronLookupReport } from "@/lib/padron/contract";

export default function FiscalProfileResult({ report }: { report: PadronLookupReport }) {
  const homologation = report.environment === "homologacion";
  const category = report.fiscalProfile.monotributoCategory;
  const reasons = {
    explicit_tax: homologation ? "Se identificó una inscripción tributaria explícita y activa en la respuesta de prueba." : "Se identificó una inscripción tributaria explícita y activa en la respuesta del Padrón.",
    no_supported_tax: "El Padrón devolvió datos de la persona, pero no evidencia suficiente para determinar una condición soportada. La ausencia de IVA no significa exención.",
    ambiguous_data: "La respuesta contiene datos incompletos, desconocidos o contradictorios; no se asignó una condición fiscal.",
    not_found: homologation ? "El Padrón de homologación informó que no existe una persona para ese CUIT. Esto no indica que el CUIT no exista en producción." : "El Padrón de producción informó que no existe una persona para ese CUIT. No se asignaron valores fiscales.",
  };
  return <>
    <h2 id="lookup-result-title">Resultado de {homologation ? "homologación" : "producción"}</h2>
    <p>CUIT consultado: {report.cuit}. Entorno: {homologation ? "homologación" : "producción"}.</p>
    <p>Autenticación WSAA: correcta. Respuesta del Padrón: recibida.</p>
    {report.razonSocial ? <p>Nombre o razón social: {report.razonSocial}</p> : null}
    <p>Condición frente al IVA: <strong>{({ ri: "Responsable inscripto", monotributista: "Monotributista", exento: "Exento", "no-determinada": "No determinada" })[report.condition]}</strong>.</p>
    <p>{reasons[report.reason]}</p>
    <p>Categoría actual de monotributo: {category ? <><strong>{category.category}</strong> — {category.description}. ID: {category.id}. Período: {category.period}.</> : "No disponible en la respuesta."}</p>
    <p>El período de la categoría corresponde a su estado inicial informado; no reconstruye el historial de categorías.</p>
    {report.fiscalProfile.activities.length ? <div><h3>Actividades económicas</h3><ul>{report.fiscalProfile.activities.map((activity, index) => <li key={`${activity.id}-${activity.period}-${index}`}>{activity.id}{activity.description ? ` — ${activity.description}` : ""}. Período: {activity.period}.</li>)}</ul></div> : <p>Actividades económicas: no disponibles en la respuesta.</p>}
    <p>Fuente: {report.source} (Constancia, getPersona_v2).</p>
    <p>Fecha de consulta: {report.checkedAt}. El resultado no se actualiza automáticamente.</p>
    <p>La categoría y las actividades no reemplazan una verificación de habilitación para facturar.</p>
  </>;
}
