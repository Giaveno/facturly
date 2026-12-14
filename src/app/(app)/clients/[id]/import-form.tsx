"use client";
import React, { useEffect, useReducer, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { importTransition, initialImportState, isImportPreview, isConfirmation, responseError } from "./import-workflow";
import { money } from "../../dashboard/presentation";
import styles from "../../dashboard/dashboard.module.css";
export default function ImportForm({ clientId }: { clientId: string }) {
  const router = useRouter();
  const [state, dispatch] = useReducer(importTransition, initialImportState);
  const [file, setFile] = useState<File | null>(null);
  const [from, setFrom] = useState(""); const [to, setTo] = useState(""); const [coverage, setCoverage] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  function invalidate(field: string) { active.current?.abort(); active.current = null; dispatch({ type: "change", field }); }
  async function send(mode: "preview" | "confirm") {
    if (active.current || !file || !from || !to || !coverage || (mode === "confirm" && (!state.preview || state.preview.counts.conflict > 0))) return;
    const controller = new AbortController(); active.current = controller;
    dispatch({ type: "start", phase: mode });
    const data = new FormData(); data.set("file", file); data.set("from", from); data.set("to", to); data.set("coverageDeclared", "true");
    if (mode === "confirm" && state.preview) { data.set("confirm", "true"); data.set("expectedFileHash", state.preview.fileHash); }
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(`/api/clients/${clientId}/history-import/${mode}`, { method: "POST", body: data, signal: controller.signal });
      const body: unknown = await response.json();
      if (active.current !== controller) return;
      if (!response.ok) { dispatch({ type: "error", message: responseError(body) }); return; }
      if (mode === "preview" && isImportPreview(body)) dispatch({ type: "preview", preview: body });
      else if (mode === "confirm" && isConfirmation(body)) {
        dispatch({ type: "confirmed", message: `${body.repeated ? "Esta importación ya estaba confirmada" : "Importación confirmada"}. Recibo ${body.receiptId}: ${body.newCount} nuevos y ${body.matchedCount} coincidentes.` });
        router.refresh();
      } else dispatch({ type: "error", message: "La respuesta no es válida. Volvé a previsualizar antes de confirmar." });
    } catch {
      if (active.current === controller) dispatch({ type: "error", message: mode === "confirm" ? "No se pudo verificar la confirmación. Revisá el historial antes de reintentar; reenviar el mismo archivo es idempotente." : "No se pudo obtener la vista previa. Volvé a intentar." });
    } finally { clearTimeout(timer); if (active.current === controller) active.current = null; }
  }
  const enabled = !!file && !!from && !!to && from <= to && coverage && !state.busy;
  return <section id="history-import" className={`surface ${styles.card}`} aria-labelledby="import-title"><h2 id="import-title">Importar historial XLSX de ARCA</h2><p>Exportá Mis Comprobantes Emitidos para el CUIT de este cliente en producción. Incluí todos los tipos y puntos de venta del intervalo, incluso si no hubo actividad. No subas comprobantes recibidos.</p><p>Un único XLSX, máximo 5 MiB. Indicá las fechas inclusivas de la exportación. Se valida el emisor y se concilia cada identidad fiscal. No se conserva el archivo ni información de receptores. Importar no habilita emisión ni requiere consultar el perfil fiscal.</p><form className={styles.form} onSubmit={event => { event.preventDefault(); void send("preview"); }}><label>Archivo XLSX<input type="file" disabled={state.busy === "confirm"} accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required onChange={event => { invalidate("file"); setFile(event.target.files?.item(0) ?? null); }} /></label><div className={styles.grid}><label>Desde<input type="date" disabled={state.busy === "confirm"} required value={from} onChange={event => { invalidate("from"); setFrom(event.target.value); }} /></label><label>Hasta<input type="date" disabled={state.busy === "confirm"} required value={to} min={from} onChange={event => { invalidate("to"); setTo(event.target.value); }} /></label></div><label className={styles.checkbox}><input type="checkbox" disabled={state.busy === "confirm"} checked={coverage} required onChange={event => { invalidate("coverageDeclared"); setCoverage(event.target.checked); }} />Incluye todos los tipos y puntos de venta del período</label><div className={styles.actions}><button className="button" type="submit" disabled={!enabled}>{state.busy === "preview" ? "Previsualizando…" : "1. Previsualizar sin guardar"}</button></div></form>{state.preview ? <section aria-labelledby="preview-title"><h3 id="preview-title">Vista previa · Producción</h3><p>{state.preview.counts.new} nuevos · {state.preview.counts.matched} coincidentes · {state.preview.counts.conflict} conflictos</p><ul>{state.preview.monthTotals.map(total => <li key={`${total.month}-${total.currency}`}>{total.month}: {money(total.totalCentavos, total.currency)} · {total.documentCount} documentos</li>)}</ul><div className={`${styles.tableWrap} ${styles.preview}`}><table className={styles.table}><caption>Identidades fiscales conciliadas, sin datos de receptores</caption><thead><tr><th>PV / tipo / número</th><th>Fecha</th><th>Neto</th><th>Estado</th></tr></thead><tbody>{state.preview.rows.map(row => <tr key={`${row.pointOfSale}-${row.documentType}-${row.documentNumber}`}><td>{row.pointOfSale} / {row.documentType} / {row.documentNumber}</td><td>{row.date}</td><td>{money(row.totalCentavos, row.currency)}</td><td>{{ new: "Nuevo", matched: "Coincidente", conflict: "Conflicto" }[row.status]}</td></tr>)}</tbody></table></div>{state.preview.counts.conflict ? <p role="alert">Hay conflictos. No se puede confirmar ni sobrescribir evidencia.</p> : <p>La confirmación vuelve a validar el archivo original y la evidencia actual. Ningún dato se guardó en la vista previa.</p>}<button className="button" type="button" disabled={!enabled || state.preview.counts.conflict > 0} onClick={() => { void send("confirm"); }}>{state.busy === "confirm" ? "Confirmando…" : "2. Confirmar importación"}</button></section> : null}<p role="status" aria-live="polite">{state.message ?? (state.busy ? "Procesando la solicitud…" : "")}</p></section>;
}
