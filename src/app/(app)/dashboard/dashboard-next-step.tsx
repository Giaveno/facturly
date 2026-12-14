import React from "react";
import Link from "next/link";
import { ClipboardCheck, FileCheck, TriangleAlert, ChevronRight } from "lucide-react";
import type { DashboardKpiModel } from "@/lib/dashboard/kpis";
import { parseReviewQuery, reviewHref } from "@/lib/review/query";
import type { ReviewQueue } from "@/lib/review/queue";
import styles from "./dashboard-next-step.module.css";

export function DashboardNextStep({ model, company = "" }: { model: DashboardKpiModel; company?: string }) {
  const href = (status: ReviewQueue) => company ? reviewHref(parseReviewQuery({ company, status })) : `/review?status=${status}`;
  return <section id="dashboard-next-step" className={styles.card} aria-label="Tu próximo paso"><header className={styles.heading}><h2>Tu próximo paso</h2><p>Lo que necesita tu atención · todas las fechas</p></header>
    <div className={styles.tasks}><div className={styles.row}><span className={styles.icon}><ClipboardCheck aria-hidden="true" /></span><div className={styles.copy}><strong>Comprobantes por revisar</strong><span>Pendientes, revisados y errores de extracción</span>{model.review ? <nav aria-label="Colas de revisión"><Link href={href("pending")}>{model.review.pending} pendientes</Link><Link href={href("reviewed")}>{model.review.reviewed} revisados</Link><Link href={href("problems")}>{model.review.extractionFailed} errores de extracción</Link><span>Esta vista también incluye problemas fiscales</span></nav> : <span>Revisión no disponible; no se reemplaza por cero.</span>}</div><span className={styles.count}>{model.review?.required ?? "—"}</span></div>
      <Link className={styles.row} href={href("ready")}><span className={`${styles.icon} ${styles.blue}`}><FileCheck aria-hidden="true" /></span><span className={styles.copy}><strong>Aprobados por emitir</strong><span>{model.review ? `${model.review.approved} aprobados, pendientes de emisión` : "Sin información"}</span></span><span className={styles.count}>{model.review?.approved ?? "—"}</span><ChevronRight aria-hidden="true" /></Link>
      <div className={styles.row}><span className={styles.icon}><TriangleAlert aria-hidden="true" /></span><span className={styles.copy}><strong>Resultados por resolver</strong><span>Conteo no disponible</span></span><span className={styles.count} aria-label="No disponible">—</span></div></div>
    <div className={styles.note}><strong>Un paso a la vez.</strong>Guardar, revisar, aprobar y emitir son acciones independientes. La aprobación no garantiza todos los requisitos para emitir.</div>
  </section>;
}
