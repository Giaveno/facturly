import React from "react";
import Link from "next/link";
import type { ArcaEnvironment } from "@/adapters/arca/constants";
import type { ClientDashboard } from "@/lib/dashboard/service";
import { ClientOverview } from "../../dashboard/presentation";
import { companyInitials, formatCompanyCuit } from "../company-presentation";
import FiscalProfile from "./fiscal-profile";
import ImportForm from "./import-form";
import HistoryCoverage from "./history-coverage";
import styles from "./company-detail.module.css";

interface CompanyDetailProps {
  dashboard: ClientDashboard;
  environment: ArcaEnvironment | null;
  fingerprint: string | null;
}

const conditions: Record<ClientDashboard["client"]["condicionIva"], string> = { ri: "Responsable inscripto", monotributista: "Monotributista", exento: "Exento", consumidorFinal: "Consumidor final" };

export default function CompanyDetail({ dashboard, environment, fingerprint }: CompanyDetailProps) {
  const { client } = dashboard;
  return <main className={`page-content ${styles.detail}`}>
    <nav aria-label="Ruta de navegación" className={styles.breadcrumb}><Link href="/clients">Empresas</Link><span aria-hidden="true">/</span><span aria-current="page">{client.razonSocial}</span></nav>
    <header className={styles.heading}><div><h1>{client.razonSocial}</h1><p>Información e historial fiscal de producción de tu empresa.</p></div><Link className={styles.returnLink} href="/clients">Volver a empresas</Link></header>
    <div className={styles.identity}>
      <span className={styles.initials} aria-hidden="true">{companyInitials(client.razonSocial)}</span>
      <dl className={styles.facts}><div><dt>CUIT</dt><dd>{formatCompanyCuit(client.cuit)}</dd></div><div><dt>Condición de IVA</dt><dd>{conditions[client.condicionIva]}</dd></div>{client.ptoVta !== undefined ? <div><dt>Punto de venta</dt><dd>{String(client.ptoVta).padStart(4, "0")}</dd></div> : null}</dl>
      <a className={styles.importLink} href="#history-import">Importar histórico ARCA</a>
    </div>
    <nav aria-label="Secciones de la empresa" className={styles.sections}><a href="#company-summary">Resumen</a><a href="#company-fiscal">Datos fiscales</a><a href="#company-history">Histórico y cobertura</a><a href="#history-import">Importar histórico</a></nav>
    <section id="company-summary" className={styles.section} aria-labelledby="company-summary-title"><h2 id="company-summary-title">Resumen</h2><ClientOverview dashboard={dashboard} /></section>
    <section id="company-fiscal" className={styles.section} aria-labelledby="company-fiscal-title"><h2 id="company-fiscal-title">Datos fiscales</h2><div className={styles.storedIdentity}><h3>Datos del emisor guardados</h3><p>Estos datos están guardados en Facturly; no son una consulta actual a ARCA.</p><dl className={styles.facts}><div><dt>Razón social</dt><dd>{client.razonSocial}</dd></div><div><dt>CUIT</dt><dd>{formatCompanyCuit(client.cuit)}</dd></div><div><dt>Condición de IVA</dt><dd>{conditions[client.condicionIva]}</dd></div>{client.ptoVta !== undefined ? <div><dt>Punto de venta</dt><dd>{String(client.ptoVta).padStart(4, "0")}</dd></div> : null}</dl></div><FiscalProfile key={`${client.id}-${client.cuit}-${environment}-${fingerprint}`} cuit={client.cuit} fingerprint={fingerprint} environment={environment} /></section>
    <HistoryCoverage dashboard={dashboard} />
    <ImportForm key={`${client.id}-${client.cuit}`} clientId={client.id} />
  </main>;
}
