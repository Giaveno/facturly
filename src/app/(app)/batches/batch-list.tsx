"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { listBatches } from "@/lib/batches/batches";
import { ArrowUpFromLine, ArrowRight, Folder, Layers, Pencil } from "lucide-react";
import { batchFilters, batchProgress, filterBatches, type BatchFilter } from "./batch-presentation";
import styles from "./batch-list.module.css";
import { ReportDownload } from "../report-download";
import { BatchZipDownload } from "./batch-zip-download";
import EmissionControls from "../review/emission-controls";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

type BatchCounts = Awaited<ReturnType<typeof listBatches>>[number]["counts"];
export function BatchStateCounts({ counts }: { counts: BatchCounts }) {
  return <dl className={styles.counts} aria-label="Estado de los comprobantes">
    <div><dt>Por revisar</dt><dd>{counts.pending}</dd></div>
    <div><dt>Revisados</dt><dd>{counts.reviewed}</dd></div>
    <div><dt>Pendientes de facturar</dt><dd>{counts.ready}</dd></div>
    <div><dt>Procesando</dt><dd>{counts.processing}</dd></div>
    <div><dt>Con problemas</dt><dd>{counts.problems}</dd></div>
    <div><dt>Rechazados</dt><dd>{counts.rejected}</dd></div>
    <div><dt>Emitidos</dt><dd>{counts.history}</dd></div>
  </dl>;
}

export default function BatchList({ batches, downloadableBatchIds, environment }: { batches: Awaited<ReturnType<typeof listBatches>>; downloadableBatchIds: string[]; environment?: "production" | "homologacion" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [filter, setFilter] = useState<BatchFilter>("all");
  const visibleBatches = filterBatches(batches, filter);
  const downloadable = new Set(downloadableBatchIds);
  async function act(id: string, action: "rename" | "close", name?: string) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/batches", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, action, name }) });
      if (!response.ok) {
        setMessage(response.status === 409 ? "El lote todavía tiene trabajo pendiente. Actualizá los datos antes de cerrarlo." : response.status === 400 ? "Usá un nombre de 1 a 100 caracteres, sin controles ni símbolos < >." : "No se pudo actualizar el lote.");
        return;
      }
      setMessage(action === "close" ? "Lote cerrado. Los tickets y sus imágenes se conservan." : "Nombre actualizado.");
      router.refresh();
    } catch { setMessage("No se pudo conectar con el servicio."); }
    finally { setBusy(false); }
  }
  return <section className={styles.list} aria-label="Lotes de comprobantes">
    <div className={styles.pills} role="group" aria-label="Filtrar lotes por estado">
      {batchFilters.map(option => <button key={option.value} type="button" className={styles.pill} aria-pressed={filter === option.value} onClick={() => setFilter(option.value)}>{option.label}</button>)}
    </div>
    <p className={styles.feedback} role="status" tabIndex={message ? 0 : undefined}>{message}</p>
    {!batches.length ? <div className={styles.empty}>
      <span className={styles.emptyIcon}><Folder size={24} aria-hidden="true" /></span>
      <h2>Todavía no hay lotes.</h2>
      <p>Cargá comprobantes para crear un lote y seguir el trabajo de cada empresa.</p>
      <Link className={styles.primary} href="/"><ArrowUpFromLine size={16} aria-hidden="true" />Cargar comprobantes</Link>
    </div> : !visibleBatches.length ? <div className={styles.empty} role="status">
      <span className={styles.emptyIcon}><Folder size={24} aria-hidden="true" /></span>
      <h2>No hay lotes {filter === "closed" ? "cerrados" : "abiertos"}.</h2>
      <p>Elegí Todos los lotes para volver a ver los grupos de trabajo.</p>
    </div> : <div className={styles.grid}>{visibleBatches.map(batch => {
      const progress = batchProgress(batch);
      return <article className={styles.card} key={batch.id}>
      <div className={styles.cardHeading}>
        <span className={styles.batchIcon}><Layers size={19} aria-hidden="true" /></span>
        <span className={batch.closed ? styles.closed : styles.open}>{batch.closed ? "Cerrado" : "Abierto"}</span>
        <button className={styles.rename} type="button" aria-label={`Renombrar lote ${batch.name}`} disabled={busy} onClick={() => { const name = window.prompt("Nombre del lote (1 a 100 caracteres)", batch.name); if (name !== null) void act(batch.id, "rename", name); }}>Renombrar<Pencil size={19} aria-hidden="true" /></button>
      </div>
      <div className={styles.identity}>
        <h2>{batch.name}</h2>
        <p>{batch.company}<br />Creado el <time dateTime={new Date(batch.createdAt).toISOString()}>{new Date(batch.createdAt).toLocaleDateString("es-AR")}</time></p>
      </div>
      <div className={styles.progress} aria-hidden="true">
        <span className={styles.finished} style={{ width: `${progress.finishedWidth}%` }} />
        <span className={styles.approved} style={{ width: `${progress.approvedWidth}%` }} />
      </div>
      <div className={styles.stats}><span>{progress.finished} de {batch.ticketCount} finalizados</span><span>{progress.approved} por emitir</span></div>
      <div className={styles.downloads}>
        {batch.counts.problems > 0 && <Link href={`/review?batch=${encodeURIComponent(batch.id)}&status=problems`}>Con problemas ({batch.counts.problems})</Link>}
        {batch.counts.ready > 0 && <Link href={`/review?batch=${encodeURIComponent(batch.id)}&status=ready`}>Aprobados sin emitir ({batch.counts.ready})</Link>}
        {batch.counts.history > 0 && <Link href={`/reports?company=${encodeURIComponent(batch.clientId)}&batch=${encodeURIComponent(batch.id)}`}>Ventas de producción</Link>}
      </div>
      <div className={styles.actions}>
        <Link className={styles.review} aria-label={`Ver registros de ${batch.name}: Pendientes de revisión`} href={`/review?batch=${encodeURIComponent(batch.id)}`}>Ver registros<ArrowRight size={15} aria-hidden="true" /></Link>
        <button className={styles.close} type="button" disabled={busy || batch.closed || batch.counts.pending + batch.counts.reviewed + batch.counts.ready + batch.counts.processing + batch.counts.problems > 0} onClick={() => { if (window.confirm("¿Cerrar este lote? No se eliminará ningún ticket ni imagen.")) void act(batch.id, "close"); }}>Cerrar lote</button>
      </div>
      {downloadable.has(batch.id) && <div className={styles.downloads}>
        <BatchZipDownload batchId={batch.id} />
        <ReportDownload query={"batchId=" + encodeURIComponent(batch.id)} label="Excel del lote" />
      </div>}
      <Dialog>
        <DialogTrigger asChild><button type="button" className={styles.details}>Detalle de estados</button></DialogTrigger>
        <DialogContent className={styles.statesDialog}>
          <DialogHeader><DialogTitle>Estado del lote</DialogTitle><DialogDescription>{batch.name} · {batch.company}</DialogDescription></DialogHeader>
          <BatchStateCounts counts={batch.counts} />
        </DialogContent>
      </Dialog>
      <div className={styles.emission}>
        <EmissionControls kind="batch" id={batch.id} environment={environment} context={{batch:batch.name,issuer:batch.company}} ready={batch.counts.ready > 0} />
      </div>
    </article>;
    })}</div>}
  </section>;
}
