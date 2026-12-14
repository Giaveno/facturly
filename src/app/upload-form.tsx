"use client";

import React, { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useCompanyContext, useCompanyGuard } from "./(app)/company-context";
import { resolveCompanyPreference } from "@/lib/company-context";
import Link from "next/link";
import { ArrowUpRight, Check, ClipboardCheck, FileImage, Plus, ShieldCheck, Upload, X } from "lucide-react";

import { AppSelect } from "@/components/ui/app-select";
import styles from "./upload-form.module.css";

type UploadClient = { id: string; razonSocial: string; cuit: string };

type UploadBatch = { id: string; clientId: string; name: string; closed: boolean };

export default function UploadForm({ clients, batches = [] }: { clients: UploadClient[]; batches?: UploadBatch[] }) {
  const [batchMode, setBatchMode] = useState("create");
  const [batchId, setBatchId] = useState("");
  const [batchName, setBatchName] = useState(() => `Lote ${new Date().toISOString().slice(0, 10)}`);
  const company = useCompanyContext();
  const desiredClientId = resolveCompanyPreference(company?.preference ?? { kind: "absent" }, clients);
  const [clientId, setClientId] = useState(desiredClientId);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [schedulingPending, setSchedulingPending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const requestVersion = useRef(0);
  const contextUnavailable = company?.ready === false;
  const [savedBatch, setSavedBatch] = useState<UploadBatch | null>(null);
  const openBatches = [...batches, ...(savedBatch && !batches.some(batch => batch.id === savedBatch.id) ? [savedBatch] : [])].filter(batch => batch.clientId === clientId && !batch.closed);

  const changeClient = useCallback((value: string) => {
    setClientId(value); setBatchId("");
  }, []);
  const clearTemporary = useCallback(() => {
    requestVersion.current++;
    setFiles([]); setSavedBatch(null); setBatchId(""); setBatchMode("create");
    setFeedback(""); setSchedulingPending(false); setSubmitting(false); setDragging(false);
    if (input.current) input.current.value = "";
  }, []);
  useCompanyGuard({ dirty: files.length > 0, blocked: submitting, clear: clearTemporary });
  useEffect(() => { if (clientId !== desiredClientId && company) changeClient(desiredClientId); }, [desiredClientId, clientId, company, changeClient]);
  function selectClient(value: string) {
    if (value === clientId) return;
    if (company) company.select(value, "upload-company-select");
    else changeClient(value);
  }

  function addFiles(incoming: File[]) {
    setFiles(current => [...current, ...incoming.filter(file => !current.some(existing => existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified))]);
    setFeedback("");
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || !files.length) return;
    const version = ++requestVersion.current;
    setSubmitting(true);
    setFeedback("Cargando comprobantes…");
    const form = event.currentTarget;
    try {
      const data = new FormData(form);
      data.delete("photos");
      files.forEach(file => data.append("photos", file));
      const response = await fetch("/api/upload", { method: "POST", body: data });
      const result: { error?: string; batchId?: string; rows?: unknown[]; saved?: boolean } = await response.json().catch(() => ({}));
      if (version !== requestVersion.current) return;
      setFeedback(response.ok
        ? `Carga recibida. Se registraron ${result.rows?.length ?? 0} comprobante(s) para procesar.`
        : result.saved ? "La carga quedó guardada, pero parte del OCR está pendiente de programación. Abrí el lote en Revisión y usá Recuperar procesamiento; no vuelvas a subir estos archivos."
        : result.error === "Identical file already uploaded for this company" ? "Ya se cargó un archivo idéntico para esta empresa. No se agregó ningún ticket: revisá el lote original o quitá el archivo repetido."
        : result.error ?? "No se pudo completar la carga. Revisá los archivos e intentá nuevamente.");
      if (response.ok || result.saved) {
        setSchedulingPending(result.saved === true);
        setFiles([]);
        if (result.batchId) {
          setBatchId(result.batchId);
          setBatchMode("append");
          setSavedBatch({ id: result.batchId, clientId, name: batchName, closed: false });
        }
      }
    } catch {
      if (version !== requestVersion.current) return;
      setFeedback("No se pudo conectar con el servicio. Revisá tu conexión e intentá nuevamente.");
    } finally {
      if (version === requestVersion.current) setSubmitting(false);
    }
  }

  return <div className={styles.layout}>
    <form className={`surface form-stack ${styles.form}`} onSubmit={onSubmit}>
      <section className={styles.section} aria-labelledby="upload-company">
        <h2 id="upload-company">01 · Organizá la carga</h2>
        <div className={styles.fields}>
      {clients.length ? <div className={styles.companyField}><label>Empresa emisora<AppSelect aria-label="Empresa emisora" id="upload-company-select" name="clientId" value={clientId} onValueChange={selectClient} required disabled={submitting || contextUnavailable} placeholder="Seleccioná una empresa" options={clients.map(client => ({ value: client.id, label: `${client.razonSocial} · CUIT ${client.cuit}` }))} /></label></div> : <div className="empty-state"><strong>Primero necesitás registrar una empresa emisora.</strong><p>Después vas a poder asociar cada carga a un cliente real.</p><Link className="button" href="/clients">Ir a Clientes</Link></div>}
      <label>Destino de la carga<AppSelect aria-label="Destino de la carga" value={batchMode} disabled={submitting} onValueChange={setBatchMode} options={[{ value: "create", label: "Crear un lote" }, { value: "append", label: "Agregar archivos a uno abierto" }]} /></label>
      {batchMode === "create" ? <label className={styles.batchField}>Nombre del lote<input name="batchName" value={batchName} onChange={event => setBatchName(event.target.value)} maxLength={100} required disabled={submitting} /></label> : <label className={styles.batchField}>Lote abierto<AppSelect aria-label="Lote abierto" name="batchId" value={batchId} onValueChange={setBatchId} required disabled={submitting} placeholder="Seleccioná un lote" options={openBatches.map(batch => ({ value: batch.id, label: batch.name }))} /></label>}
        </div>
      <p className="helper-note"><Link href={clientId ? `/invoice-import?clientId=${encodeURIComponent(clientId)}` : "/invoice-import"}>¿Tenés una planilla? Importar desde Excel</Link></p>
      </section>
      <section className={styles.section} aria-labelledby="upload-files">
        <div className={styles.sectionHeading}><h2 id="upload-files">02 · Agregá los comprobantes</h2><span className={styles.count}>{files.length ? `${files.length} archivo(s)` : "Sin archivos seleccionados"}</span></div>
      <div className={`dropzone ${dragging ? "is-dragging" : ""}`} onDragOver={event => { event.preventDefault(); if (!submitting && !contextUnavailable && clients.length) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); if (!submitting && !contextUnavailable && clients.length) addFiles(Array.from(event.dataTransfer.files)); }}>
        <span className="upload-icon"><Upload size={24} aria-hidden="true" /></span><h3>Arrastrá tus comprobantes acá</h3><p>o elegí archivos desde tu computadora</p>
        <input ref={input} className="sr-only" id="receipt-photos" name="photos" type="file" tabIndex={-1} accept="image/jpeg,image/png,image/webp" multiple disabled={submitting || contextUnavailable || !clients.length} aria-label="Fotos de comprobantes" onChange={event => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
        <button className="button" type="button" disabled={submitting || contextUnavailable || !clients.length} onClick={() => input.current?.click()}><Plus size={15} aria-hidden="true" />Elegir archivos</button>
        <small>JPG, PNG y WebP · Hasta 10 imágenes</small><small>10 MiB por archivo · Hasta 25 MiB por envío; el servidor valida los límites.</small>
      </div>
      </section>
      <div className="upload-footer"><button type="submit" aria-busy={submitting} disabled={!clients.length || !clientId || !files.length || submitting || (batchMode === "append" && !batchId)}>Guardar comprobantes<ArrowUpRight size={15} aria-hidden="true" /></button></div>
      <div className={styles.uploadOutcome}>
        <p role="status">{feedback}</p>
      {savedBatch && <Link href={`/review?batch=${encodeURIComponent(savedBatch.id)}${schedulingPending ? "&status=processing" : ""}`}>Revisar este lote</Link>}
      </div>
      {files.length > 0 && <div className="file-list">
        <ul aria-label="Archivos seleccionados">{files.map((file, index) => <li className="file-row" key={`${file.name}-${file.lastModified}-${index}`}><span className="file-thumb"><FileImage size={17} aria-hidden="true" /></span><div className="file-meta"><strong>{file.name}</strong><small>{new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 }).format(file.size / 1024 / 1024)} MiB</small></div><button className="icon-button" type="button" aria-label={`Quitar ${file.name}`} disabled={submitting} onClick={() => setFiles(current => current.filter((_, itemIndex) => itemIndex !== index))}><X size={16} aria-hidden="true" /></button></li>)}</ul>
        <button className="text-button" type="button" disabled={submitting} onClick={() => setFiles([])}>Vaciar selección</button>
      </div>}
      <details className="privacy-note"><summary>Privacidad y procesamiento de imágenes</summary><p className="helper-note">El OCR con Gemini solo se activa explícitamente en el servidor. Si lo habilitás, usá únicamente comprobantes sintéticos o completamente anonimizados: las imágenes se envían a Google y el nivel de privacidad y las cuotas dependen de tu proyecto de AI Studio.</p></details>
    </form>
    <aside className={styles.aside} aria-labelledby="upload-help">
      <h2 id="upload-help">El original siempre a mano</h2>
      <p>Cargá transferencias, capturas o comprobantes de cobro. Cada registro conserva su imagen y empresa de origen.</p>
      <ul className={styles.benefits}>
        <li><Check size={15} aria-hidden="true" /><span>Un mismo archivo no se repite dentro de una empresa.</span></li>
        <li><ClipboardCheck size={15} aria-hidden="true" /><span>Podés corregir, confirmar la revisión y aprobar por separado.</span></li>
        <li><ShieldCheck size={15} aria-hidden="true" /><span>La emisión se solicita en un paso posterior. Nada se emite sin tu aprobación.</span></li>
      </ul>
    </aside>
  </div>;
}
