import React from "react";
import styles from "./lookup.module.css";
import { getDb } from "@/lib/db/client";
import { getCredentialInfo } from "@/lib/credentials/service";
import LookupForm from "./lookup-form";
import { isLookupEnvironment } from "@/lib/padron/contract";

export const dynamic = "force-dynamic";
export default async function CuitLookupPage() {
  const environment = process.env.ARCA_ENV;
  const enabled = isLookupEnvironment(environment);
  const info = enabled ? await getCredentialInfo(getDb()) : null;
  return <main className={`page-content ${styles.page}`}>
    <div className={`page-heading ${styles.heading}`}><div><h1>Consulta de CUIT</h1><p className="lede">{environment === "production" ? "Consulte la condición frente al IVA, categoría y actividades devueltas por Constancia de producción, sin emitir comprobantes." : "Consulte la condición frente al IVA devuelta por el Padrón de homologación, sin emitir comprobantes."}</p></div></div>
    <LookupForm key={`${environment}-${info?.fingerprint ?? "none"}`} fingerprint={info?.fingerprint ?? null} enabled={enabled} environment={isLookupEnvironment(environment) ? environment : undefined} />
  </main>;
}
