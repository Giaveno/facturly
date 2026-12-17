import React from "react";
import Link from "next/link";
import { requireAccountantSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getPortfolioDashboard, type PortfolioDashboardResult } from "@/lib/dashboard/service";
import { dashboardDate } from "@/lib/dashboard/aggregate";
import { Upload, Plus } from "lucide-react";
import { DashboardCompanies } from "./dashboard-companies";
import { DashboardNextStep } from "./dashboard-next-step";
import styles from "./dashboard-page.module.css";
import { listClients } from "@/lib/clients/clients";
import { countDashboardReview } from "@/lib/review/pagination";
import { buildDashboardKpis } from "@/lib/dashboard/kpis";
import { buildDashboardEvolution } from "@/lib/dashboard/evolution";
import { parseDashboardQuery, scopeDashboardPortfolio, type DashboardSearchParams } from "@/lib/dashboard/query";
import { companyHref } from "@/lib/company-context";
import { DashboardKpis } from "./dashboard-kpis";
import { DashboardFilters } from "./dashboard-filters";
import { DashboardEvolution } from "./dashboard-evolution";
import { getDashboardActivity, type DashboardActivityResult } from "@/lib/dashboard/activity";
import { DashboardActivity } from "./dashboard-activity";
import { companySummary } from "./company-summary";

export const dynamic = "force-dynamic";

export default async function DashboardPage({ searchParams }: { searchParams?: Promise<DashboardSearchParams> }) {
  await requireAccountantSession();
  const params = await searchParams ?? {};
  let result: PortfolioDashboardResult;
  try { result = await getPortfolioDashboard(getDb()); } catch { result = { status: "unavailable" }; }
  const companies = await Promise.resolve().then(() => listClients(getDb())).catch(() => null);
  const asOf = result.status === "ready" ? result.asOf : dashboardDate() ?? "";
  const query = parseDashboardQuery(params, companies, asOf);
  const selectedCompany = query.status === "ready" ? query.company : "";
  const companyName = companies?.find(company => company.id === selectedCompany)?.razonSocial;
  const scoped = query.status === "ready" ? scopeDashboardPortfolio(result, query.company) : { status: "unavailable" } satisfies PortfolioDashboardResult;
  const metadata = selectedCompany ? companies?.filter(company => company.id === selectedCompany) ?? null : companies;
  const counts = query.status === "ready" ? await Promise.resolve().then(() => selectedCompany ? countDashboardReview(getDb(), selectedCompany) : countDashboardReview(getDb())).catch(() => null) : null;
  const model = buildDashboardKpis(scoped, metadata, counts, params.month === undefined ? undefined : query.status === "ready" ? query.month : undefined);
  const activity: DashboardActivityResult = query.status === "ready"
    ? await Promise.resolve().then(() => getDashboardActivity(getDb())).catch((): DashboardActivityResult => ({ status: "unavailable" }))
    : { status: "unavailable" };
  const summary = selectedCompany && query.status === "ready" && scoped.status === "ready"
    ? await Promise.resolve().then(() => companySummary(getDb(), selectedCompany, query.month, asOf))
      .catch(() => {
        console.error("Dashboard company summary unavailable");
        return <p role="status">No se pudo cargar la comparación mensual.</p>;
      })
    : null;
  return <main className={`page-content ${styles.dashboard}`}>
    <header className={styles.heading}><div><p className={styles.eyebrow}>{asOf ? new Intl.DateTimeFormat("es-AR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${asOf}T12:00:00Z`)) : "Corte no disponible"}</p><h1>Tu estudio, en orden.</h1><p className={styles.subtitle}>Todas tus empresas, cada comprobante y el próximo paso.</p></div><div className={styles.actions}>
      {query.status === "ready" ? <Link className={styles.button} href={companyHref("/", selectedCompany)}><Upload aria-hidden="true" />Cargar comprobantes</Link> : null}
      <Link className={`${styles.button} ${styles.primary}`} href="/emission"><Plus aria-hidden="true" />Nueva factura</Link>
    </div></header>
    <DashboardFilters companies={companies} query={query} asOf={asOf} />
    {query.status === "ready" ? <>
      <DashboardKpis model={model} company={selectedCompany} companyName={companyName} />
      {summary}
      <div className={styles.mainGrid}>
        <DashboardEvolution model={buildDashboardEvolution(scoped)} />
        <DashboardNextStep model={model} company={selectedCompany} />
      </div>
      <div className={styles.bottomGrid}>
        <DashboardCompanies result={scoped} companies={metadata} month={model.month ?? undefined} />
        <DashboardActivity result={activity} />
      </div>
    </> : <p role="status">No se muestran indicadores ni cartera hasta validar los filtros. Restablecé los filtros para recuperar la vista actual.</p>}
    <footer className={styles.footer}><details><summary>Alcance de la vista</summary><p>La emisión manual tiene su propia selección de empresa; el filtro del dashboard no la configura.</p><p>Evidencia observada, sin llamadas a ARCA. El corte es actual, no una instantánea histórica.</p></details><span>Facturly · Hecho para simplificar tu día</span></footer>
  </main>;
}
