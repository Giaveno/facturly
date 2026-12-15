"use client";

import { previewPage, issueText } from "@/lib/invoice-import/preview-page";
import { saveDownload } from "../save-download";

import React, { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useCompanyContext, useCompanyGuard } from "../company-context";
import { resolveCompanyPreference, type CompanyPreference } from "@/lib/company-context";
import Link from "next/link";
import { ArrowLeft, ArrowRight, CheckCheck, Download, FileCheck2, FileSpreadsheet, ShieldCheck, SquarePen, Trash2 } from "lucide-react";
import styles from "./import-form.module.css";
import { AppSelect } from "@/components/ui/app-select";
import { Button } from "@/components/ui/button";
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell, TableCaption } from "@/components/ui/table";
import { ivaConditionLabels } from "@/domain/review-fiscal-data";
import type { ExcelSimulation } from "@/lib/invoice-import/simulation";
import type { previewInvoiceImport } from "@/lib/invoice-import/service";
import type { EditableInvoiceField, InvoiceEditableDraft, InvoiceImportIssue, InvoiceOverrides, InvoiceSelection } from "@/lib/invoice-import/contract";
import { RowValues } from "./row-editor";
import { editableDrafts, updateOverrides, excludeRow, includedDrafts, previewTotals } from "./preview-state";
import { flushSync } from "react-dom";
import { RegistryProgress, readPreview, type ReportProgress } from "./registry-progress";
import { PilotCheck } from "./pilot-check";
import { SalesPreviewDialog } from "./sales-preview-dialog";

function pesos(cents: number) {
  return "$ " + Math.floor(cents / 100).toLocaleString("es-AR") + "," + String(cents % 100).padStart(2, "0");
}

export function SimulationSummary({ result }: { result: ExcelSimulation }) {
  const { groups, ready, review, problems } = result;
  return <details className={styles.simulation}>
    <summary>
      Simulación del lote · A {groups.A.count} · B {groups.B.count} · C {groups.C.count}
      {problems.length > 0 && <strong> · Con errores fiscales ({problems.length})</strong>}
    </summary>
    <div className={styles.simulationBody}>
      <p>Solo ventas nuevas con datos verificados. No se guardan comprobantes ni se solicita un CAE.</p>
      <div className={styles.breakdown} tabIndex={0} role="region" aria-label="Importes simulados en pesos">
        <table aria-label="Simulación por tipo de factura">
          <thead><tr><th>Factura</th><th>Cantidad</th><th>Neto</th><th>IVA</th><th>Total</th></tr></thead>
          <tbody>{Object.entries(groups).filter(([, group]) => group.count > 0).map(([type, group]) =>
            <tr key={type}><th scope="row">{type}</th><td>{group.count}</td><td>{pesos(group.net)}</td>
              <td>{pesos(group.iva)}</td><td>{pesos(group.total)}</td></tr>)}</tbody>
          <tfoot><tr><th scope="row">Simulado</th><td>{ready.count}</td><td>{pesos(ready.net)}</td>
            <td>{pesos(ready.iva)}</td><td>{pesos(ready.total)}</td></tr></tfoot>
        </table>
      </div>
      {review.count > 0 && <p>Fuera del cálculo por IVA sin verificar · {review.count} ventas por {pesos(review.total)}</p>}
      {problems.length > 0 && <ul>{problems.map(problem =>
        <li key={problem.row}>Fila {problem.row} · {problem.reason}</li>)}</ul>}
    </div>
  </details>;
}

const filters = {
  all: "Todas", issues: "Solo problemas", ready: "Listas", review: "A revisión",
  error: "Con errores", matched: "Ya registradas", emitted: "Ya facturadas", mismatch: "Nombre distinto",
};
type Filter = keyof typeof filters;
interface ImportClient { id: string; razonSocial: string; cuit: string }
type Preview = Awaited<ReturnType<typeof previewInvoiceImport>>;
const emptyOverrides = (): InvoiceOverrides => ({ version: 1, rows: [] });
const emptySelection = (): InvoiceSelection => ({ version: 1, excludedRows: [] });
export default function ImportForm({ clients, initialClientId, productionPilot = false, batchPilot = false, consultationOnly = false }: { clients: ImportClient[]; initialClientId?: string | string[]; productionPilot?: boolean; batchPilot?: boolean; consultationOnly?: boolean }) {
  const company = useCompanyContext();
  const initialPreference: CompanyPreference = initialClientId === undefined ? { kind: "absent" } : typeof initialClientId === "string" && initialClientId ? { kind: "identity", id: initialClientId } : { kind: "invalid" };
  const desiredClientId = resolveCompanyPreference(company?.preference ?? initialPreference, clients);
  const [clientId, setClientId] = useState(desiredClientId);
  const fileInput = useRef<HTMLInputElement>(null);
  const previewTable = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [pageIndex, setPageIndex] = useState(0);
  const progress = useRef<ReportProgress>(null);
  const previewId = useRef("");
  const [autoNames, setAutoNames] = useState(new Map<number, string>());
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => activeRequest.current?.abort(), []);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [destination, setDestination] = useState<{ href: string; review: boolean } | null>(null);
  const [overrides, setOverrides] = useState<InvoiceOverrides>(emptyOverrides);
  const [selection, setSelection] = useState<InvoiceSelection>(emptySelection);
  const [validated, setValidated] = useState(false);
  const [editing, setEditing] = useState(false);
  const [failures, setFailures] = useState<InvoiceImportIssue[]>([]);
  const requestVersion = useRef(0);
  const pending = useRef(false);
  const requestMode = useRef<"preview" | "confirm">("preview");
  const drafts = editableDrafts(preview?.originalDrafts ?? preview?.drafts ?? [], overrides);
  const included = includedDrafts(drafts, selection);
  const includedRows = preview?.rows.filter(row => !selection.excludedRows.includes(row.row)) ?? [];
  const previewRowsByNumber = new Map(preview?.rows.map(row => [row.row, row]));
  const currentErrors = [...preview?.errors ?? [], ...preview?.dateIssues ?? []]
    .filter(error => error.row === null || !selection.excludedRows.includes(error.row));
  const byRow = new Map<number, InvoiceImportIssue[]>();
  for (const issue of [...currentErrors, ...failures]) {
    if (issue.row !== null) byRow.set(issue.row, [...byRow.get(issue.row) ?? [], issue]);
  }
  const counts = { all: included.length, issues: 0, error: 0, matched: 0, emitted: 0, review: 0, ready: 0, mismatch: 0 };
  const failedCuits = new Set<string>();
  const visible = included.filter(draft => {
    const row = previewRowsByNumber.get(draft.row);
    const report = preview?.registry?.[draft.row];
    if (report?.problem) failedCuits.add(draft.recipientCuit.replace(/[ -]/g, ""));
    const group = byRow.has(draft.row) || !row || row.disposition === "conflict" ? "error"
      : row.disposition === "matched" ? (row.emitted ? "emitted" : "matched")
      : report?.problem ? "review" : report?.mismatch ? "mismatch" : "ready";
    const problem = group === "error" || group === "review" || group === "mismatch" || !!report?.mismatch;
    counts[group]++;
    if (report?.mismatch && group !== "mismatch") counts.mismatch++;
    if (problem) counts.issues++;
    return filter === "all" || filter === group || (filter === "issues" && problem) || (filter === "mismatch" && report?.mismatch);
  });
  const { page, pages, items } = previewPage(visible, pageIndex);
  const pilotSelection = batchPilot ? !!preview?.pilot?.binding : !productionPilot || (includedRows.length === 1 && includedRows[0]?.concept === 2 && includedRows[0].recipientMode === "consumer_final");
  const complete = validated && !editing && included.length > 0 && includedRows.length === included.length && !currentErrors.length;
  const totals = complete ? previewTotals(includedRows) : null;
  const selectionNotice = complete && !totals
    ? (includedRows.some(row => row.disposition === "conflict")
      ? "Excluí las referencias en conflicto para calcular el total."
      : "El total supera el límite de precisión. Dividí las ventas en archivos más chicos.")
    : totals?.newCount === 0 ? "Este archivo no agrega ventas nuevas." : null;
  const simulation = totals?.newCount ? preview?.simulation : null;
  const valid = !consultationOnly && !!preview && !!totals?.newCount && !simulation?.problems.length && pilotSelection;
  const identified = includedRows.filter(row => row.recipientMode === "identified" && row.disposition === "new");
  const reviewCount = identified.filter(row => !preview?.expectedConditions[row.recipientCuit]).length;
  const issues = failures.length ? failures : currentErrors;
  const includedRowNumbers = new Set(included.map(row => row.row));
  const issueCount = issues.length + Number(!!message && !!preview);
  const canRetry = (!validated || failedCuits.size > 0) && !busy && !editing && included.length > 0;
  const status = busy ? (requestMode.current === "confirm" ? "Confirmando…" : "Validando cambios…")
    : issueCount ? `${issueCount} ${issueCount === 1 ? "problema" : "problemas"}`
      : validated && identified.length ? `${identified.length - reviewCount} con IVA verificado · ${reviewCount} para Revisión`
        : included.length ? "Aprobar no emite." : "No hay filas incluidas.";
  const reset = useCallback(() => {
    activeRequest.current?.abort();
    previewId.current = "";
    setAutoNames(new Map());
    setFilter("all"); setPageIndex(0);
    requestVersion.current++; pending.current = false; setBusy(false); setPreview(null); setOverrides(emptyOverrides()); setSelection(emptySelection()); setValidated(false); setEditing(false); setFailures([]); setDestination(null); setMessage("");
  }, []);
  const clearTemporary = useCallback(() => {
    reset(); setFile(null);
    if (fileInput.current) fileInput.current.value = "";
  }, [reset]);
  useCompanyGuard({ dirty: !!file || !!preview, blocked: busy && requestMode.current === "confirm", clear: clearTemporary });
  useEffect(() => { if (company && desiredClientId !== clientId) setClientId(desiredClientId); }, [company, desiredClientId, clientId]);
  function selectClient(value: string) {
    if (value === clientId) return;
    if (company) company.select(value, "invoice-company-select");
    else { clearTemporary(); setClientId(value); }
  }
  function change(draft: InvoiceEditableDraft, field: EditableInvoiceField, value: string) {
    if (pending.current) return;
    if (draft[field] === value) return;
    let nextOverrides = updateOverrides(overrides, draft, field, value);
    if (field === "recipientCuit" && autoNames.get(draft.row) === draft.recipientName) {
      nextOverrides = updateOverrides(nextOverrides, draft, "recipientName", "");
    }
    if (field === "recipientName" || field === "recipientCuit") {
      const remaining = new Map(autoNames);
      remaining.delete(draft.row);
      setAutoNames(remaining);
    }
    setValidated(false); setOverrides(nextOverrides); setFailures([]); setMessage("");
    return submit("preview", selection, nextOverrides);
  }
  function exclude(row: number) {
    if (pending.current) return;
    const nextSelection = excludeRow(selection, row);
    requestVersion.current++; setSelection(nextSelection); setValidated(false); setEditing(false); setFailures([]); setMessage("");
    if (includedDrafts(drafts, nextSelection).length > 0) void submit("preview", nextSelection, overrides);
  }
  async function submit(mode: "preview" | "confirm", nextSelection = selection, nextOverrides = overrides) {
    if (!clientId || !file || pending.current || (mode === "confirm" && (editing || !valid))) return;
    if (preview && includedDrafts(drafts, nextSelection).length === 0) return;
    requestMode.current = mode;
    const version = ++requestVersion.current;
    const payload = JSON.stringify(nextOverrides);
    pending.current = true;
    setBusy(true); setValidated(false); setMessage(""); setDestination(null); setFailures([]);
    try {
      const data = new FormData();
      const headers = new Headers();
      if (mode === "preview") {
        previewId.current ||= crypto.randomUUID();
        headers.set("Accept", "application/x-ndjson");
        headers.set("X-Preview-Id", previewId.current);
        activeRequest.current = new AbortController();
      }
      data.append("file", file);
      data.append("overrides", payload);
      data.append("selection", JSON.stringify(nextSelection));
      if (mode === "confirm" && preview) {
        data.append("binding", preview.binding);
        data.append("expectedConditions", JSON.stringify(preview.expectedConditions));
        data.append("confirmed", "true");
      }
      const response = await fetch(`/api/invoice-import/${mode}?clientId=${encodeURIComponent(clientId)}`, { method: "POST", body: data, headers, signal: mode === "preview" ? activeRequest.current?.signal : undefined });
      if (!response.ok) {
        const failure: { error?: string; errors?: InvoiceImportIssue[] } = await response.json();
        if (version !== requestVersion.current) return;
        setMessage((failure.error ?? "No se pudo procesar el archivo.") + " Sus cambios se conservaron; valide nuevamente antes de confirmar.");
        setFailures(failure.errors ?? []);
        return;
      }
      if (mode === "preview") {
        const result = await readPreview(response, value => {
          if (version === requestVersion.current) progress.current?.(value);
        });
        if ("error" in result) {
          if (version === requestVersion.current) setMessage(result.error);
          return;
        }
        if (version !== requestVersion.current) return;
        setAutoNames(previous => {
          const names = new Map(previous);
          for (const row of result.filled ?? []) {
            const name = result.registry[row]?.name;
            if (name) names.set(row, name);
          }
          return names;
        });
        setPreview(result); setOverrides(result.overrides); setSelection(result.selection); setValidated(true);
      } else {
        const result: { reviewHref: string; approvedCount: number; reviewedCount: number; hasReviewed: boolean; repeated: boolean; pilotInvoiceId?: string; receipt: { matchedCount: number } } = await response.json();
        if (version !== requestVersion.current) return;
        setDestination({ href: result.reviewHref, review: !!result.pilotInvoiceId || result.hasReviewed });
        setMessage(result.repeated ? "Esta importación ya estaba registrada. No se agregaron ventas." : result.pilotInvoiceId
          ? `Factura de servicios guardada en Revisión. Identificador para el piloto: ${result.pilotInvoiceId}.`
          : `Importación confirmada: ${result.approvedCount} aprobadas para emitir · ${result.reviewedCount} guardadas para verificar el IVA en Revisión · ${result.receipt.matchedCount} ya registradas.`);
        setFile(null);
        setFilter("all"); setPageIndex(0); setAutoNames(new Map()); previewId.current = "";
        if (fileInput.current) fileInput.current.value = "";
        setPreview(null); setOverrides(emptyOverrides()); setSelection(emptySelection());
      }
    } catch { if (version === requestVersion.current) setMessage("No se pudo conectar con el servicio. Sus cambios se conservaron. Valide nuevamente antes de confirmar."); }
    finally { if (version === requestVersion.current) { pending.current = false; setBusy(false); } }
  }
  function previewSubmit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void submit("preview"); }
  function goToIssueRow(row: number, disclosure: HTMLDetailsElement | null) {
    flushSync(() => {
      setFilter("all");
      setPageIndex(previewPage(included, 0, row).page);
    });
    const target = previewTable.current?.querySelector<HTMLElement>(`[data-import-row="${row}"]`);
    if (!target) return;
    if (disclosure) disclosure.open = false;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }
  return <main className={`page-content ${styles.page}`}>
    <div className={`page-heading ${styles.heading}`}><div><h1>Importar ventas desde Excel</h1><p className="lede">Una fila, una factura. Prepará tus ventas sin volver a cargarlas a mano.</p></div><Link className={styles.quiet} href={company?.href("/") ?? "/"}><ArrowLeft size={16} aria-hidden="true" />Volver a cargas</Link></div>
    <ol className={styles.steps} aria-label="Etapas de la importación"><li aria-current="step"><i>1</i>Preparar archivo</li><li><i>2</i>Revisar vista previa</li><li><i>3</i>{consultationOnly ? "Verificar datos" : productionPilot ? "Guardar para revisión" : "Confirmar y aprobar"}</li></ol>
    <aside className={styles.historyCompact}><span>Los comprobantes ya facturados en ARCA se importan desde el detalle de la empresa.</span><Link href={company?.href("/clients") ?? "/clients"}>Ir a empresas</Link></aside>
    <div className={styles.workbench}>
      <form className={styles.controls} onSubmit={previewSubmit} aria-busy={busy} aria-label="Controles de importación">
        <section className={styles.formSection}><h2 className={styles.sectionLabel}>Empresa emisora</h2><label className={styles.field}>¿Para qué empresa vas a facturar?<AppSelect aria-label="Empresa emisora" id="invoice-company-select" value={clientId} disabled={busy || company?.ready === false} onValueChange={selectClient} placeholder="Seleccione una empresa" options={clients.map(client => ({ value: client.id, label: `${client.razonSocial} · CUIT ${client.cuit}` }))} /></label></section>
        <section className={styles.formSection}>
          <div className={styles.template}><div><h3>Usá la plantilla de Facturly</h3><p>Con los encabezados y formatos listos para completar.</p></div>{clientId ? <a className={styles.secondary} href={`/api/invoice-import/template?clientId=${encodeURIComponent(clientId)}`}><Download size={16} aria-hidden="true" />Descargar plantilla XLSX</a> : <p>Seleccione una empresa para descargar su plantilla. <Link href="/clients">Administrar clientes</Link></p>}</div>
          <label className={styles.upload} htmlFor="invoice-file"><span className={styles.dropIcon}><FileSpreadsheet size={24} aria-hidden="true" /></span><strong>Subí tu Excel de ventas nuevas</strong><span id="file-help">Archivo XLSX · Hasta 5 MiB y 1.000 filas<br />Hoja «Facturas» · Formato facturly-invoices-v1</span><input ref={fileInput} id="invoice-file" type="file" aria-label="Seleccionar Excel de ventas" aria-describedby="file-help" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy || !clientId} onChange={event => { reset(); setFile(event.target.files?.[0] ?? null); }} /></label>
          <p className={styles.fileName}>{file?.name ?? "Ningún archivo seleccionado"}</p>
          <details className={styles.help}><summary>Reglas de la plantilla</summary><p>Una fila por factura, un ítem por fila. Una hoja, sin fórmulas ni enlaces externos. No se utiliza OCR ni inteligencia artificial. Conserve referencias externas estables para evitar duplicados. Cantidad vacía equivale a 1. Para servicios complete Servicio desde, Servicio hasta y Vencimiento de pago. La columna Fecha es la fecha fiscal solicitada, no se reemplaza por la fecha de aprobación.</p></details>
        </section>
        <div className={styles.formFooter}>{busy && !preview && <RegistryProgress ref={progress} />}<Button type="submit" aria-busy={busy} disabled={busy || !clientId || !file || editing}>{busy && requestMode.current === "preview" ? "Validando Excel y consultando Padrón…" : "Generar vista previa"}<ArrowRight size={16} aria-hidden="true" /></Button></div>
      </form>
      <aside className={styles.aside}><h3>{consultationOnly ? "Padrón de producción" : batchPilot ? "Piloto por lote" : productionPilot ? "Piloto de servicios en producción" : "Ventas nuevas, listas para emitir"}</h3><p>{consultationOnly ? "Consultá CUIT reales y revisá las diferencias en el Excel. Esta instancia es de solo consulta, con la facturación desactivada." : batchPilot ? "Hasta 10 ventas, $100.000 por factura y $500.000 por lote. Se guardan para revisión. La emisión requiere otra confirmación." : productionPilot ? "Importá una sola factura de servicios a consumidor final. Se guardará en Revisión para aprobarla por separado." : "La vista previa consulta el IVA de cada CUIT en Padrón. Al confirmar, se aprueban las ventas a consumidor final y las verificadas. Si la condición cambia o no se puede verificar, la venta pasa a Revisión. El envío fiscal se realiza después, por separado."}</p><ul><li><FileCheck2 size={15} aria-hidden="true" />Cada fila representa una factura con un único ítem.</li><li><ShieldCheck size={15} aria-hidden="true" />La referencia externa evita repetir una venta.</li><li><SquarePen size={15} aria-hidden="true" />Corregí los datos o excluí filas en la vista previa.</li></ul><div className={styles.history}><Download size={19} aria-hidden="true" /><div><strong>¿Ya fueron facturadas en ARCA?</strong><p>Importá el histórico desde el detalle de la empresa.</p><Link href={company?.href("/clients") ?? "/clients"}>Ir a empresas <ArrowRight size={15} aria-hidden="true" /></Link></div></div></aside>
    </div>
    <SalesPreviewDialog available={!!preview} busy={busy} editing={editing} fileName={file?.name ?? ""} issuer={clients.find(client => client.id === clientId)?.razonSocial ?? ""} feedback={<>
      {!preview && message && <div role="status" className={styles.feedback}><p>{message}</p>{destination && <Link className={styles.primary} href={destination.href}><ArrowRight size={16} aria-hidden="true" />{destination.review ? "Abrir en Revisión" : "Ver facturas pendientes de emisión"}</Link>}</div>}
    </>} footer={<>
      <div className={styles.previewStatus}>
        {busy && requestMode.current === "preview" && <RegistryProgress ref={progress} />}
        <span role="status" className={(issueCount && !busy) || (busy && requestMode.current === "preview") ? styles.srOnly : undefined}>{!busy && !issueCount && selectionNotice ? selectionNotice : consultationOnly && !issueCount ? "Solo consulta · Emisión desactivada" : productionPilot && validated && !issueCount ? (pilotSelection ? "Se guardará para revisión." : batchPilot ? "Revisá los límites y las observaciones del piloto." : "Incluí una sola fila de servicios a consumidor final.") : status}</span>
        {!!issueCount && !busy && <details className={styles.issuePopover}>
          <summary>{status}</summary>
          <div className={styles.issueList} tabIndex={0} role="region" aria-label="Problemas de la importación">{message && <p>{message}</p>}{issues.length > 0 && <ul>{issues.map((error, index) => {
            const row = error.row;
            return <li key={index}>{row === null ? "Archivo" : `Fila ${row}`}{error.header ? ` · ${error.header}` : ""}: {error.message}{row !== null && includedRowNumbers.has(row) && <button type="button" className={styles.issueJump} onClick={event => goToIssueRow(row, event.currentTarget.closest("details"))}>Ir a fila {row}</button>}</li>;
          })}</ul>}</div>
        </details>}
      </div>
      <div className={styles.actions}><Button data-reserved={!canRetry} disabled={!canRetry} type="button" variant="outline" onClick={() => void submit("preview")}>{validated && failedCuits.size ? "Reintentar consultas (" + failedCuits.size + ")" : "Reintentar validación"}</Button>{!consultationOnly && <Button type="button" aria-busy={busy} disabled={busy || !valid} onClick={() => void submit("confirm")}><CheckCheck size={16} aria-hidden="true" />{productionPilot ? "Guardar para revisión" : reviewCount === totals?.newCount && reviewCount > 0 ? "Guardar para revisión" : "Confirmar y aprobar"}</Button>}</div>
    </>}>
    {preview && <section className={styles.preview} aria-label="Vista previa de facturas">
      <div className={styles.summary} aria-label="Resumen de la vista previa">
        <p><strong>{included.length} incluidas</strong> · {selection.excludedRows.length} excluidas</p>
        {totals && totals.newCount < includedRows.length && <>
          <p>Ya registradas <strong>{pesos(totals.registeredAmount)}</strong></p>
          <p>Total incluido <strong>{pesos(totals.total)}</strong></p>
        </>}
        <p>Ventas nuevas <strong>{totals ? pesos(totals.newAmount) : "—"}</strong></p>
      </div>
      {simulation && <SimulationSummary result={simulation} />}
      {simulation && preview.pilot && file && <PilotCheck key={preview.binding} pilot={preview.pilot} file={file} overrides={overrides} selection={selection} clientId={clientId} />}
      <div className={styles.filters} role="group" aria-label="Filtrar filas del Excel">
        {(Object.keys(filters) as Filter[]).map(key => (
          <button key={key} type="button" disabled={busy || editing} aria-pressed={filter === key}
            data-kind={key} onClick={() => { setPageIndex(0); setFilter(key); }}>
            {filters[key]} <strong>{validated || key === "all" || !included.length ? counts[key] : "—"}</strong>
          </button>
        ))}
      </div>
      {filter !== "all" && <p>El filtro muestra {visible.length} de {included.length} filas.{!consultationOnly && " La confirmación incluye todas las filas sin excluir."}</p>}
      {(pages > 1 || issues.length > 0) && <div className={styles.actions}>
        {pages > 1 && <>
          <Button type="button" variant="outline" disabled={!page || busy || editing} onClick={() => setPageIndex(page - 1)}>Anterior</Button>
          <span id="preview-page-label" aria-current="page"><span className={styles.srOnly}>Vista previa de facturas, desplazamiento horizontal. </span>Página {page + 1} de {pages}</span>
          <Button type="button" variant="outline" disabled={page + 1 >= pages || busy || editing} onClick={() => setPageIndex(page + 1)}>Siguiente</Button>
        </>}
        {issues.length > 0 && <Button type="button" variant="outline" onClick={() => saveDownload(new Blob([issueText(issues)], {type:"text/plain;charset=utf-8"}), "observaciones.txt")}>Descargar observaciones</Button>}
      </div>}
      <div ref={previewTable} className={styles.scroll} tabIndex={0} role="region" aria-label="Vista previa completa; desplazamiento horizontal" aria-labelledby={pages > 1 ? "preview-page-label" : undefined}><Table><TableCaption className={styles.srOnly}>Facturas a aprobar · ARS</TableCaption><TableHeader><TableRow>{["Factura", "Fecha fiscal", "Destinatario", "Descripción", "Cant.", "Unitario", "Total", "Estado", "Excluir"].map(label => <TableHead key={label} scope="col">{label}</TableHead>)}</TableRow></TableHeader><TableBody>{included.length === 0 && <TableRow><TableCell colSpan={9}>No hay filas incluidas.</TableCell></TableRow>}{included.length > 0 && !visible.length && <TableRow><TableCell colSpan={9}>Sin filas para este filtro. <button className={styles.issueJump} type="button" onClick={() => setFilter("all")}>Mostrar todas</button></TableCell></TableRow>}{items.map(row => {
        const previewRow = previewRowsByNumber.get(row.row);
        const disposition = previewRow?.disposition;
        const report = validated ? preview.registry?.[row.row] : undefined;
        const errors = byRow.get(row.row) ?? [];
        const state = !validated ? "Por validar" : disposition === "matched" ? (previewRow?.emitted ? "Ya facturada" : "Ya registrada")
          : disposition === "conflict" ? "Conflicto" : errors.length || !previewRow ? "Con errores"
          : report?.problem ? "A revisión" : report?.mismatch ? "Nombre distinto" : "Lista";
        const invoiceType = validated ? previewRow?.invoiceType : null;
        const checkIva = validated && disposition === "new" && previewRow?.recipientMode === "identified";
        const condition = checkIva ? preview.expectedConditions[previewRow.recipientCuit] : undefined;
        const typeLabel = invoiceType === 1 ? "Factura A" : invoiceType === 6 ? "Factura B" : invoiceType === 11 ? "Factura C"
          : "Tipo pendiente";
        const readOnly = disposition === "matched" || disposition === "conflict";
        return <TableRow key={row.row} data-import-row={row.row} tabIndex={-1}><TableCell className={styles.reference}><strong className={styles.invoiceType}>{typeLabel}</strong>
          {checkIva && <small className={condition ? undefined : styles.unverified}>{condition ? ivaConditionLabels[condition] : "IVA sin verificar"}</small>}
          <small>Fila {row.row}</small><span title={row.externalReference}>{row.externalReference}</span></TableCell><RowValues draft={row} errors={errors} registryName={report?.mismatch ? report.name : undefined} filled={validated && autoNames.get(row.row) === row.recipientName} busy={busy} readOnly={readOnly} onEditing={setEditing} onChange={(field, value) => change(row, field, value)} /><TableCell><span className={styles.status} title={readOnly ? "Datos de solo lectura" : undefined}>{state}</span>
          {report?.problem && <small className={styles.warning}>{report.problem}</small>}
          {disposition === "conflict" && <small className={styles.warning}>Referencia registrada con otros datos.</small>}
          {errors.map((error, i) => <small key={i} className={styles.rowError}>{error.message}</small>)}</TableCell><TableCell className={styles.sticky}><Button variant="ghost" size="icon-lg" type="button" className={styles.trash} disabled={busy} aria-label={`Excluir fila ${row.row} de esta importación`} onClick={() => exclude(row.row)}><Trash2 size={18} aria-hidden="true" /></Button></TableCell></TableRow>;
      })}</TableBody></Table></div>
    </section>}
    </SalesPreviewDialog>
  </main>;
}
