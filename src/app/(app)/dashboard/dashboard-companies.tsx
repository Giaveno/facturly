import React from "react";
import Link from "next/link";
import { ArrowRight, ChevronRight } from "lucide-react";
import type { PortfolioDashboardResult } from "@/lib/dashboard/service";
import { buildDashboardKpis, type DelegationCompany } from "@/lib/dashboard/kpis";
import { DashboardState, money } from "./presentation";
import styles from "./dashboard-companies.module.css";

export function DashboardCompanies({ result, companies, month }: { result: PortfolioDashboardResult; companies: readonly DelegationCompany[] | null; month?: string }) {
  return <section className={styles.card} aria-label="Tus empresas">
    <header className={styles.heading}><div><h2>Tus empresas</h2><p>Un vistazo a la actividad de cada emisor · {month ?? "mes no disponible"}</p></div></header>
    {result.status !== "ready" ? <DashboardState status={result.status} /> : !result.clients.length ? <p className={styles.message}>No hay clientes registrados.</p> : <div className={styles.scroll}><table className={styles.table}>
      <thead><tr><th scope="col">EMPRESA</th><th scope="col">FACTURACIÓN DEL MES</th><th scope="col">DELEGACIÓN LOCAL</th><th scope="col"><span className={styles.accessible}>Gestión</span></th></tr></thead>
      <tbody>{result.clients.map(entry => {
        const metadata = companies?.find(company => company.id === entry.client.id);
        const model = buildDashboardKpis({ status: "ready", asOf: result.asOf, clients: [entry] }, metadata ? [metadata] : null, null, month);
        const finance = model.finance;
        return <tr key={entry.client.id}><td><div className={styles.company}><span className={styles.avatar} aria-hidden="true">{entry.client.razonSocial.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join("").toUpperCase()}</span><div><strong>{entry.client.razonSocial}</strong><span className={styles.secondary}>CUIT {entry.client.cuit}</span></div></div>{entry.warnings.length ? <p className={styles.warning} role="status">Métricas no disponibles: {entry.warnings.join(", ")}</p> : null}<details className={styles.provenance}><summary>Procedencia e historial</summary><p>Última importación: {entry.sources?.lastImportedAt ?? "No disponible"}</p><Link href={`/clients/${entry.client.id}#history-import`}>Importar historial XLSX</Link></details></td>
          <td>{finance.status === "ready" ? <>{finance.totals.length ? finance.totals.map(total => <strong className={styles.amount} key={total.currency}>{money(total.totalCentavos, total.currency)}</strong>) : <strong>Sin evidencia monetaria</strong>}<span className={styles.secondary}>{finance.documentCount} comprobantes · {finance.coverage === "full" ? "Cobertura declarada del intervalo" : finance.coverage === "partial" ? "Cobertura parcial" : "Cobertura desconocida"}</span></> : <><strong>Sin información</strong><span className={styles.secondary}>{finance.reason === "TOTAL_OVERFLOW" || entry.warnings.includes("TOTAL_OVERFLOW") ? "Total fuera del rango seguro" : "Métricas no disponibles"}</span></>}</td>
          <td><span className={`${styles.badge} ${metadata?.delegationEnabled ? styles.registered : ""}`}>{metadata ? metadata.delegationEnabled ? "Registrada" : "Pendiente" : "Sin información"}</span></td>
          <td><Link className={styles.manage} href={`/clients/${entry.client.id}`} aria-label={`Administrar empresa ${entry.client.razonSocial}`}><ChevronRight aria-hidden="true" /></Link></td></tr>;
      })}</tbody>
    </table></div>}
    <footer className={styles.footer}><span>{result.status === "ready" ? `${result.clients.length} empresas en esta vista` : "Empresas no disponibles"}</span><Link href="/clients">Ver todas las empresas <ArrowRight aria-hidden="true" /></Link></footer>
  </section>;
}
