"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { listBatches } from "@/lib/batches/batches";
import { ArrowUpFromLine, ArrowUpRight, Layers } from "lucide-react";
import styles from "./batch-list.module.css";

export default function BatchList({ batches }: { batches: Awaited<ReturnType<typeof listBatches>> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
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
    {message && <p className={styles.feedback} role="status">{message}</p>}
    {!batches.length ? <div className={styles.empty}>
      <Layers size={28} aria-hidden="true" />
      <h2>Todavía no hay lotes.</h2>
      <p>Cargá comprobantes para crear un lote y seguir el trabajo de cada empresa.</p>
      <Link className={styles.primary} href="/"><ArrowUpFromLine size={16} aria-hidden="true" />Cargar comprobantes</Link>
    </div> : batches.map(batch => <article className={styles.card} key={batch.id}>
      <div className={styles.cardHeading}>
        <div className={styles.identity}><h2>{batch.name}</h2><p>{batch.company}</p></div>
        <span className={batch.closed ? styles.closed : styles.open}>{batch.closed ? "Cerrado" : "Abierto"}</span>
      </div>
      <div className={styles.metadata}>
        <span>Creado el <time dateTime={new Date(batch.createdAt).toISOString()}>{new Date(batch.createdAt).toLocaleDateString("es-AR")}</time></span>
        <span><strong>{batch.ticketCount}</strong> tickets</span>
      </div>
      <dl className={styles.counts} aria-label="Estado de los comprobantes">
        <div className={styles.pending}><dt>Por revisar</dt><dd>{batch.counts.pending}</dd></div>
        <div><dt>Revisados</dt><dd>{batch.counts.reviewed}</dd></div>
        <div><dt>Procesando</dt><dd>{batch.counts.processing}</dd></div>
        <div><dt>Con problemas</dt><dd>{batch.counts.problems}</dd></div>
        <div><dt>Rechazados</dt><dd>{batch.counts.rejected}</dd></div>
        <div><dt>Emitidos</dt><dd>{batch.counts.history}</dd></div>
      </dl>
      <div className={styles.actions}>
        <Link className={styles.primary} href={`/review?batch=${encodeURIComponent(batch.id)}`}>Revisar lote<ArrowUpRight size={16} aria-hidden="true" /></Link>
        <div className={styles.secondaryActions}>
          <button type="button" disabled={busy} onClick={() => { const name = window.prompt("Nombre del lote (1 a 100 caracteres)", batch.name); if (name !== null) void act(batch.id, "rename", name); }}>Renombrar</button>
          <button type="button" disabled={busy || batch.closed || batch.counts.pending + batch.counts.reviewed + batch.counts.processing + batch.counts.problems > 0} onClick={() => { if (window.confirm("¿Cerrar este lote? No se eliminará ningún ticket ni imagen.")) void act(batch.id, "close"); }}>Cerrar lote</button>
        </div>
      </div>
    </article>)}
  </section>;
}
