import { resolveArcaEnvironment } from "@/lib/emission/environment";
import type { ArcaEnvironment } from "@/adapters/arca/constants";
import React from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { getDb } from "@/lib/db/client";
import { listClients } from "@/lib/clients/clients";
import { getCredentialInfo } from "@/lib/credentials/service";
import ClientsForm from "./clients-form";
import CompaniesList from "./companies-list";
import styles from "./clients.module.css";

export const dynamic = "force-dynamic";

export default async function ClientsPage() {
  const db = getDb();
  const clients = await listClients(db);
  let environment: ArcaEnvironment | undefined;
  try { environment = resolveArcaEnvironment(process.env); }
  catch { environment = undefined; }
  const queryEnabled = environment !== undefined;
  const certificate = queryEnabled ? await getCredentialInfo(db).catch(() => null) : null;

  return <main className={`page-content ${styles.page}`}>
    <div className="page-heading"><div><h1>Empresas</h1><p className="lede">Tus clientes del estudio. Cada empresa es un emisor independiente.</p></div><Link className={styles.addCompany} href="#new-company"><Plus size={17} aria-hidden="true" />Agregar empresa</Link></div>
    <CompaniesList companies={clients} fingerprint={certificate?.fingerprint ?? null} queryEnabled={queryEnabled} environment={environment} />
    <section id="new-company" tabIndex={-1} className={`surface ${styles.creationPanel}`} aria-labelledby="new-company-title"><h2 id="new-company-title">Agregar empresa</h2><div className="new-client-content"><p className="helper-note">Completá los datos de la empresa emisora y su punto de venta.</p><ClientsForm /></div></section>
  </main>;
}
