import React from "react";
import Link from "next/link";
import { Wallet, Receipt, Building2, Clock, ArrowRight } from "lucide-react";
import type { DashboardKpiModel } from "@/lib/dashboard/kpis";
import { money } from "./presentation";
import styles from "./dashboard-kpis.module.css";
import { parseReviewQuery, reviewHref } from "@/lib/review/query";
import type { ReviewQueue } from "@/lib/review/queue";

export function DashboardKpis({ model, company = "", companyName }: { model: DashboardKpiModel; company?: string; companyName?: string }) {
  const { finance, review, delegation } = model;
  const href = (status: ReviewQueue) => company ? reviewHref(parseReviewQuery({ company, status })) : `/review?status=${status}`;
  const coverage = finance.status === "ready" ? { full: "Cobertura declarada del intervalo", partial: "Cobertura parcial", unknown: "Cobertura desconocida" }[finance.coverage] : "Información financiera incompleta de la cartera";
  return <section aria-label="Indicadores de cartera" className={styles.section}>
    <div className={styles.grid}>
      <article className={styles.card}><div className={styles.top}><h2>Facturación del mes</h2><span className={styles.icon}><Wallet aria-hidden="true" /></span></div>
        {finance.status === "ready" ? finance.totals.length ? <ul className={styles.values}>{finance.totals.map(total => <li key={total.currency}>{money(total.totalCentavos, total.currency)}</li>)}</ul> : <p className={styles.value}>Sin evidencia monetaria</p> : <p className={styles.value}>Sin información</p>}
        <p className={styles.foot}>{coverage}</p>{finance.status === "unavailable" && finance.reason === "TOTAL_OVERFLOW" ? <p role="status">Total fuera del rango seguro; no se muestran importes redondeados.</p> : null}</article>
      <article className={styles.card}><div className={styles.top}><h2>Comprobantes emitidos</h2><span className={styles.icon}><Receipt aria-hidden="true" /></span></div><p className={styles.value}>{finance.status === "ready" ? finance.documentCount : "Sin información"}</p><p className={styles.foot}>Incluye emisiones e histórico informado</p></article>
      <article className={styles.card}><div className={styles.top}><h2>Empresas en gestión</h2><span className={styles.icon}><Building2 aria-hidden="true" /></span></div><p className={styles.value}>{model.companyCount ?? "Sin información"}</p>{delegation ? <p className={styles.foot}>{delegation.registered} con delegación local registrada · {delegation.pending} pendientes de registro local</p> : <p className={styles.foot}>Delegaciones locales no disponibles o cartera modificada entre consultas.</p>}</article>
      <article className={`${styles.card} ${styles.action}`}><div className={styles.top}><h2>Pendientes de revisión</h2><span className={styles.icon}><Clock aria-hidden="true" /></span></div><div className={styles.reviewValue}><p className={styles.value}>{review?.required ?? "Sin información"}</p><a href="#dashboard-next-step">Revisar <ArrowRight aria-hidden="true" /></a></div><p className={styles.foot}>{review ? `${review.approved} aprobados, pendientes de emisión` : "Revisión no disponible; no se reemplaza por cero."}</p></article>
    </div>
    <details className={styles.details}><summary>Alcance de los indicadores · {companyName ?? "Todas las empresas"} · {model.month ?? "mes no disponible"}</summary>
      <p>{companyName ?? "Todas las empresas"} · {model.month === model.asOf?.slice(0, 7) ? "Mes actual al corte" : `Mes financiero ${model.month ?? "no disponible"} · corte actual`} {model.asOf ?? "no disponible"} · Buenos Aires</p>
      <p>Intervalo financiero: {model.month ? `${model.month}-01` : "no disponible"} a {model.financialTo ?? "no disponible"}. Empresas y revisión: estado actual al consultar.</p>
      <p>Importes netos observados, por moneda. Créditos restan; sin conversión ni comparación estimada.</p><p>Identidades fiscales observadas del mes: locales e importadas, conciliadas sin duplicar. {coverage}. No certifica historia completa.</p>
      <p>Empresas registradas al consultar, sin retrotraer el registro al mes financiero. Registro local al consultar; no verifica permisos ni habilitación fiscal en ARCA.</p><Link href={company ? `/clients/${company}` : "/clients"}>{company ? "Ver empresa" : "Ver empresas"}</Link>
      <p>Todas las fechas · Conteos operativos al consultar, independientes del corte financiero.</p>{review ? <><ul>{(["pending", "reviewed", "problems", "ready"] satisfies ReviewQueue[]).map(status => <li key={status}><Link href={href(status)}>{status === "pending" ? `${review.pending} pendientes` : status === "reviewed" ? `${review.reviewed} revisados` : status === "problems" ? `${review.extractionFailed} errores de extracción` : `${review.approved} aprobados, pendientes de emisión`}</Link></li>)}</ul><p>La vista de errores también incluye problemas fiscales. La aprobación no garantiza todos los requisitos para emitir.</p></> : null}
    </details>
  </section>;
}
