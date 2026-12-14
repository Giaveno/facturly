"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ArrowRight, Search } from "lucide-react";
import type { ClientWithDelegation } from "@/lib/clients/clients";
import type { ArcaEnvironment } from "@/adapters/arca/constants";
import ClientActions from "./client-actions";
import { companyInitials, filterCompanies, formatCompanyCuit } from "./company-presentation";
import styles from "./clients.module.css";

interface CompaniesListProps {
  companies: ClientWithDelegation[];
  fingerprint: string | null;
  queryEnabled: boolean;
  environment?: ArcaEnvironment;
  initialQuery?: string;
}

const conditions: Record<string, string> = { ri: "Responsable inscripto", monotributista: "Monotributista", exento: "Exento" };

export default function CompaniesList({ companies, fingerprint, queryEnabled, environment, initialQuery = "" }: CompaniesListProps) {
  const [query, setQuery] = useState(initialQuery);
  const visible = filterCompanies(companies, query);

  return <section className="page-section" aria-labelledby="registered-clients">
    <h2 id="registered-clients" className={styles.listTitle}>Empresas registradas</h2>
    <div className={styles.searchToolbar}>
      <label className={styles.searchField}>
        <span>Buscar por razón social o CUIT</span>
        <span className={styles.searchInput}><Search size={18} aria-hidden="true" /><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar por razón social o CUIT" /></span>
      </label>
      {query ? <button type="button" onClick={() => setQuery("")}>Limpiar búsqueda</button> : null}
      <p className={styles.resultCount} role="status">{visible.length} de {companies.length} empresas</p>
    </div>
    {companies.length === 0 ? <div className="empty-state"><strong>Todavía no hay empresas registradas.</strong><p>Creá una empresa emisora para poder cargar comprobantes.</p><a href="#new-company">Agregar empresa</a></div> : visible.length === 0 ? <div className="empty-state"><strong>No encontramos empresas</strong><p>Probá con otra razón social o CUIT, o limpiá la búsqueda.</p></div> : <div className="client-grid">{visible.map(company => <article className="surface client-card" key={company.id}>
      <div className="client-card-top"><span className={`client-card-icon ${styles.initials}`} aria-hidden="true">{companyInitials(company.razonSocial)}</span><span className={`status-pill ${company.delegationEnabled ? "status-ready" : "status-muted"}`}>{company.delegationEnabled ? "Delegación registrada" : "Sin delegación"}</span></div>
      <h3><Link href={`/clients/${company.id}`}>{company.razonSocial}</Link></h3>
      <p className="client-cuit">CUIT {formatCompanyCuit(company.cuit)}</p>
      <dl className="client-fiscal-data"><div><dt>Condición de IVA</dt><dd>{conditions[company.condicionIva] ?? company.condicionIva}</dd></div><div><dt>Punto de venta</dt><dd>{String(company.ptoVta).padStart(4, "0")}</dd></div></dl>
      <div className={styles.cardFooter}><Link href={`/clients/${company.id}`}>Administrar empresa <ArrowRight size={16} aria-hidden="true" /></Link><Link href={`/clients/${company.id}#history-import`}>Ver historial e importar XLSX</Link></div>
      <details className="client-management"><summary>Editar datos y delegación</summary><ClientActions clientId={company.id} razonSocial={company.razonSocial} cuit={company.cuit} ptoVta={company.ptoVta} condicionIva={company.condicionIva} delegationEnabled={company.delegationEnabled} fingerprint={fingerprint} homologationEnabled={queryEnabled} environment={environment} /></details>
    </article>)}</div>}
    <p className="helper-note client-delegation-note">El certificado del representante puede diferir del CUIT emisor. El modo de desarrollo no determina el ambiente fiscal de ARCA. La delegación local registra tu configuración, pero no otorga permisos en ARCA. La autorización debe gestionarse por separado en ARCA.</p>
  </section>;
}
