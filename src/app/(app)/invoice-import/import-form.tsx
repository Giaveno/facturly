"use client";

import React, { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useCompanyContext, useCompanyGuard } from "../company-context";
import { resolveCompanyPreference, type CompanyPreference } from "@/lib/company-context";
import Link from "next/link";
import { ArrowLeft, ArrowRight, CheckCheck, Download, FileCheck2, FileSpreadsheet, ShieldCheck, SquarePen, Trash2 } from "lucide-react";
import styles from "./import-form.module.css";
import { AppSelect } from "@/components/ui/app-select";
import { Button } from "@/components/ui/button";
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell, TableCaption } from "@/components/ui/table";
import type { previewInvoiceImport } from "@/lib/invoice-import/service";
import type { EditableInvoiceField, InvoiceEditableDraft, InvoiceImportIssue, InvoiceOverrides, InvoiceSelection } from "@/lib/invoice-import/contract";
import { RowValues } from "./row-editor";
import { editableDrafts, updateOverrides, excludeRow, includedDrafts } from "./preview-state";
import { SalesPreviewDialog } from "./sales-preview-dialog";

interface ImportClient { id: string; razonSocial: string; cuit: string }
type Preview = Awaited<ReturnType<typeof previewInvoiceImport>>;
const emptyOverrides = (): InvoiceOverrides => ({ version: 1, rows: [] });
const emptySelection = (): InvoiceSelection => ({ version: 1, excludedRows: [] });
export default function ImportForm({ clients, initialClientId }: { clients: ImportClient[]; initialClientId?: string | string[] }) {
  const company = useCompanyContext();
  const initialPreference: CompanyPreference = initialClientId === undefined ? { kind: "absent" } : typeof initialClientId === "string" && initialClientId ? { kind: "identity", id: initialClientId } : { kind: "invalid" };
  const desiredClientId = resolveCompanyPreference(company?.preference ?? initialPreference, clients);
  const [clientId, setClientId] = useState(desiredClientId);
  const fileInput = useRef<HTMLInputElement>(null);
  const previewTable = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reviewHref, setReviewHref] = useState("");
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
  const currentErrors = preview?.errors.filter(error => error.row === null || !selection.excludedRows.includes(error.row)) ?? [];
  const valid = !!preview && validated && !editing && included.length > 0 && includedRows.length === included.length && currentErrors.length === 0 && !includedRows.some(row => row.disposition === "conflict");
  const total = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(includedRows.reduce((sum, row) => sum + row.totalCentavos, 0) / 100);
  const issues = failures.length ? failures : currentErrors;
  const includedRowNumbers = new Set(included.map(row => row.row));
  const issueCount = issues.length + Number(!!message && !!preview);
  const canRetry = !validated && !busy && !editing && included.length > 0;
  const status = busy ? (requestMode.current === "confirm" ? "Aprobando…" : "Validando cambios…")
    : issueCount ? `${issueCount} ${issueCount === 1 ? "problema" : "problemas"}` : included.length ? "Aprobar no emite." : "No hay filas incluidas.";
  const reset = useCallback(() => {
    requestVersion.current++; pending.current = false; setBusy(false); setPreview(null); setOverrides(emptyOverrides()); setSelection(emptySelection()); setValidated(false); setEditing(false); setFailures([]); setReviewHref(""); setMessage("");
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
    const nextOverrides = updateOverrides(overrides, draft, field, value);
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
    setBusy(true); setValidated(false); setMessage(""); setReviewHref(""); setFailures([]);
    try {
      const data = new FormData();
      data.append("file", file);
      data.append("overrides", payload);
      data.append("selection", JSON.stringify(nextSelection));
      if (mode === "confirm" && preview) { data.append("binding", preview.binding); data.append("confirmed", "true"); }
      const response = await fetch(`/api/invoice-import/${mode}?clientId=${encodeURIComponent(clientId)}`, { method: "POST", body: data });
      if (!response.ok) {
        const failure: { error?: string; errors?: InvoiceImportIssue[] } = await response.json();
        if (version !== requestVersion.current) return;
        setMessage((failure.error ?? "No se pudo procesar el archivo.") + " Sus cambios se conservaron; valide nuevamente antes de confirmar.");
        setFailures(failure.errors ?? []);
        return;
      }
      if (mode === "preview") {
        const result: Preview = await response.json();
        if (version !== requestVersion.current) return;
        setPreview(result); setOverrides(result.overrides); setSelection(result.selection); setValidated(true);
      } else {
        const result: { readyHref: string; approvedCount: number; repeated: boolean; receipt: { matchedCount: number } } = await response.json();
        if (version !== requestVersion.current) return;
        setReviewHref(result.readyHref);
        setMessage(`Importación confirmada: ${result.approvedCount} factura(s) aprobada(s) para emitir · ${result.receipt.matchedCount} ya registrada(s), sin modificar ni reaprobar.${result.repeated ? " Importación repetida: 0 nuevas aprobaciones." : ""}`);
        setFile(null);
        if (fileInput.current) fileInput.current.value = "";
        setPreview(null); setOverrides(emptyOverrides()); setSelection(emptySelection());
      }
    } catch { if (version === requestVersion.current) setMessage("No se pudo conectar con el servicio. Sus cambios se conservaron. Valide nuevamente antes de confirmar."); }
    finally { if (version === requestVersion.current) { pending.current = false; setBusy(false); } }
  }
  function previewSubmit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void submit("preview"); }
  function goToIssueRow(row: number, disclosure: HTMLDetailsElement | null) {
    const target = previewTable.current?.querySelector<HTMLElement>(`[data-import-row="${row}"]`);
    if (!target) return;
    if (disclosure) disclosure.open = false;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }
  return <main className={`page-content ${styles.page}`}>
    <div className={`page-heading ${styles.heading}`}><div><h1>Importar ventas desde Excel</h1><p className="lede">Una fila, una factura. Prepará tus ventas sin volver a cargarlas a mano.</p></div><Link className={styles.quiet} href={company?.href("/") ?? "/"}><ArrowLeft size={16} aria-hidden="true" />Volver a cargas</Link></div>
    <ol className={styles.steps} aria-label="Etapas de la importación"><li aria-current="step"><i>1</i>Preparar archivo</li><li><i>2</i>Revisar vista previa</li><li><i>3</i>Confirmar y aprobar</li></ol>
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
        <div className={styles.formFooter}><Button type="submit" aria-busy={busy} disabled={busy || !clientId || !file || editing}>Generar vista previa<ArrowRight size={16} aria-hidden="true" /></Button></div>
      </form>
      <aside className={styles.aside}><h3>Ventas nuevas, listas para emitir</h3><p>Esta importación crea registros aprobados. El envío fiscal se realiza después, desde pendientes de emitir.</p><ul><li><FileCheck2 size={15} aria-hidden="true" />Cada fila representa una factura con un único ítem.</li><li><ShieldCheck size={15} aria-hidden="true" />La referencia externa evita repetir una venta.</li><li><SquarePen size={15} aria-hidden="true" />Corregí los datos o excluí filas en la vista previa.</li></ul><div className={styles.history}><Download size={19} aria-hidden="true" /><div><strong>¿Ya fueron facturadas en ARCA?</strong><p>Importá el histórico desde el detalle de la empresa.</p><Link href={company?.href("/clients") ?? "/clients"}>Ir a empresas <ArrowRight size={15} aria-hidden="true" /></Link></div></div></aside>
    </div>
    <SalesPreviewDialog available={!!preview} busy={busy} editing={editing} fileName={file?.name ?? ""} issuer={clients.find(client => client.id === clientId)?.razonSocial ?? ""} feedback={<>
      {!preview && message && <div role="status" className={styles.feedback}><p>{message}</p>{reviewHref && <Link className={styles.primary} href={reviewHref}><ArrowRight size={16} aria-hidden="true" />Ver facturas pendientes de emisión</Link>}</div>}
    </>} footer={<>
      <div className={styles.previewStatus}>
        <span role="status" className={issueCount && !busy ? styles.srOnly : undefined}>{status}</span>
        {!!issueCount && !busy && <details className={styles.issuePopover}>
          <summary>{status}</summary>
          <div className={styles.issueList} tabIndex={0} role="region" aria-label="Problemas de la importación">{message && <p>{message}</p>}{issues.length > 0 && <ul>{issues.map((error, index) => {
            const row = error.row;
            return <li key={index}>{row === null ? "Archivo" : `Fila ${row}`}{error.header ? ` · ${error.header}` : ""}: {error.message}{row !== null && includedRowNumbers.has(row) && <button type="button" className={styles.issueJump} onClick={event => goToIssueRow(row, event.currentTarget.closest("details"))}>Ir a fila {row}</button>}</li>;
          })}</ul>}</div>
        </details>}
      </div>
      <div className={styles.actions}><Button data-reserved={!canRetry} disabled={!canRetry} type="button" variant="outline" onClick={() => void submit("preview")}>Reintentar validación</Button><Button type="button" aria-busy={busy} disabled={busy || !valid} onClick={() => void submit("confirm")}><CheckCheck size={16} aria-hidden="true" />Confirmar y aprobar</Button></div>
    </>}>
    {preview && <section className={styles.preview} aria-label="Vista previa de facturas">
      <div className={styles.summary} aria-label="Resumen de la vista previa">
        <p><strong>{included.length} incluidas</strong> · {selection.excludedRows.length} excluidas</p>
        <p>Total: <strong>{validated && !currentErrors.length && included.length ? `$ ${total}` : "—"}</strong></p>
      </div>
      <div ref={previewTable} className={styles.scroll} tabIndex={0} role="region" aria-label="Vista previa completa; desplazamiento horizontal"><Table><TableCaption className={styles.srOnly}>Facturas a aprobar · ARS</TableCaption><TableHeader><TableRow>{["Factura", "Fecha fiscal", "Destinatario", "Descripción", "Cant.", "Unitario", "Total", "Estado", "Excluir"].map(label => <TableHead key={label} scope="col">{label}</TableHead>)}</TableRow></TableHeader><TableBody>{included.length === 0 && <TableRow><TableCell colSpan={9}>No hay filas incluidas.</TableCell></TableRow>}{included.map(row => {
        const disposition = preview.rows.find(value => value.row === row.row)?.disposition;
        const readOnly = disposition === "matched" || disposition === "conflict";
        return <TableRow key={row.row} data-import-row={row.row} tabIndex={-1}><TableCell className={styles.reference}><strong>Fila {row.row}</strong><span title={row.externalReference}>{row.externalReference}</span></TableCell><RowValues draft={row} errors={[...currentErrors, ...failures].filter(error => error.row === row.row)} busy={busy} readOnly={readOnly} onEditing={setEditing} onChange={(field, value) => change(row, field, value)} /><TableCell><span className={styles.status} title={readOnly ? "Datos de solo lectura" : undefined}>{disposition === "matched" ? "Ya registrada" : disposition === "conflict" ? "Conflicto" : !validated ? "Por validar" : disposition === "new" ? "Nueva" : "Con errores"}</span></TableCell><TableCell className={styles.sticky}><Button variant="ghost" size="icon-lg" type="button" className={styles.trash} disabled={busy} aria-label={`Excluir fila ${row.row} de esta importación`} onClick={() => exclude(row.row)}><Trash2 size={18} aria-hidden="true" /></Button></TableCell></TableRow>;
      })}</TableBody></Table></div>
    </section>}
    </SalesPreviewDialog>
  </main>;
}
