"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { listBatches } from "@/lib/batches/batches";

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
  return <section className="page-section">
    {message && <p role="status">{message}</p>}
    {!batches.length ? <div className="empty-state"><strong>Todavía no hay lotes.</strong><Link href="/">Cargar comprobantes</Link></div> : <div className="form-stack">{batches.map(batch => <article className="surface form-stack" key={batch.id}>
      <div className="section-header"><div><h2>{batch.name}</h2><p>{batch.company} · {new Date(batch.createdAt).toLocaleDateString("es-AR")} · {batch.ticketCount} tickets</p></div><span className="batch-label">{batch.closed ? "Cerrado" : "Abierto"}</span></div>
      <p>Por revisar: {batch.counts.pending} · Revisados: {batch.counts.reviewed} · Procesando: {batch.counts.processing} · Con problemas: {batch.counts.problems} · Rechazados: {batch.counts.rejected} · Emitidos: {batch.counts.history}</p>
      <div className="heading-actions"><Link href={`/review?batch=${encodeURIComponent(batch.id)}`}>Revisar lote</Link><button type="button" disabled={busy} onClick={() => { const name = window.prompt("Nombre del lote (1 a 100 caracteres)", batch.name); if (name !== null) void act(batch.id, "rename", name); }}>Renombrar</button><button type="button" disabled={busy || batch.closed || batch.counts.pending + batch.counts.reviewed + batch.counts.processing + batch.counts.problems > 0} onClick={() => { if (window.confirm("¿Cerrar este lote? No se eliminará ningún ticket ni imagen.")) void act(batch.id, "close"); }}>Cerrar lote</button></div>
    </article>)}</div>}
  </section>;
}
