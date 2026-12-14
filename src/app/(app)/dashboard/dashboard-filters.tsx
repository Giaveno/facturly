import React from "react";
import Link from "next/link";
import { AppSelect } from "@/components/ui/app-select";
import { dashboardMonths, type DashboardQuery } from "@/lib/dashboard/query";
import styles from "./dashboard-filters.module.css";

export function DashboardFilters({ companies, query, asOf }: {
  companies: readonly { id: string; razonSocial: string }[] | null;
  query: DashboardQuery;
  asOf: string;
}) {
  const months = dashboardMonths(asOf).reverse().map(period => ({
    value: period.from.slice(0, 7),
    label: new Intl.DateTimeFormat("es-AR", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${period.from}T12:00:00Z`)),
  }));
  return <section aria-label="Filtros del dashboard" className={styles.section}>
    {query.status !== "ready" ? <p role="alert">{query.status === "invalid" ? "Filtros no válidos. Revisá la empresa y los últimos seis meses disponibles." : "No se pudo validar la empresa. Volvé a intentar; no se muestran datos de otras empresas."}</p> : null}
    <form method="get" action="/dashboard" className={styles.form} key={query.status === "ready" ? `${query.company}-${query.month}` : query.status}>
      <label htmlFor="dashboard-company">Empresa<AppSelect id="dashboard-company" name="company" defaultValue={query.status === "ready" ? query.company : ""} options={[{ value: "", label: "Todas las empresas" }, ...(companies ?? []).map(company => ({ value: company.id, label: company.razonSocial }))]} /></label>
      <label htmlFor="dashboard-month">Mes financiero<AppSelect id="dashboard-month" name="month" defaultValue={query.status === "ready" ? query.month : months[0]?.value} options={months} /></label>
      <button type="submit">Aplicar filtros</button>
      <Link href="/dashboard">Restablecer filtros</Link>
    </form>
    <details className={styles.note}><summary>Sobre los filtros</summary><p>Filtros locales del dashboard. El mes afecta los indicadores financieros; revisión conserva todas las fechas y la evolución siempre muestra los últimos seis meses al corte actual.</p></details>
  </section>;
}
