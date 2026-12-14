import React from "react";
import { Check, Layers } from "lucide-react";
import type { DashboardActivityEvent, DashboardActivityResult } from "@/lib/dashboard/activity";
import styles from "./dashboard-activity.module.css";

const labels: Record<DashboardActivityEvent["action"], string> = {
  "invoice.approved": "Comprobante aprobado",
  "invoice.rejected": "Comprobante rechazado",
  "batch.renamed": "Nombre de lote actualizado",
  "batch.closed": "Lote cerrado",
};

const timestamp = new Intl.DateTimeFormat("es-AR", {
  timeZone: "America/Argentina/Buenos_Aires",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function DashboardActivity({ result }: { result: DashboardActivityResult }) {
  return (
    <section className={styles.activity} aria-label="Actividad reciente">
      <header className={styles.heading}>
        <h2>Actividad reciente</h2>
        <p>Actividad global del estudio · todas las empresas y fechas</p>
      </header>
      {result.status === "unavailable" ? (
        <p className={styles.message}>No se pudo cargar la actividad reciente</p>
      ) : result.events.length === 0 ? (
        <p className={styles.message}>Sin actividad registrada para estos eventos</p>
      ) : (
        <>
          <ol className={styles.events}>
            {result.events.map((event, index) => (
              <li key={event.id}>
                <span className={`${styles.circle} ${index === 1 ? styles.blue : ""}`}>{event.action.startsWith("batch.") ? <Layers aria-hidden="true" /> : <Check aria-hidden="true" />}</span>
                <div><strong>{labels[event.action]}</strong><time dateTime={event.createdAt}>{timestamp.format(new Date(event.createdAt))}</time></div>
              </li>
            ))}
          </ol>
          <p className={styles.timezone}>Hora de Buenos Aires</p>
        </>
      )}
    </section>
  );
}
