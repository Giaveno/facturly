import React from "react";
import Link from "next/link";
import type { ClientDashboard, PortfolioDashboardResult } from "@/lib/dashboard/service";
import type { DashboardPeriod } from "@/lib/dashboard/aggregate";
import styles from "./dashboard.module.css";

export function money(centavos: number, currency: string) {
  const amount = BigInt(centavos);
  const absolute = amount < BigInt(0) ? -amount : amount;
  const whole = new Intl.NumberFormat("es-AR").format(absolute / BigInt(100));
  return `${currency} ${amount < BigInt(0) ? "-" : ""}${whole},${String(absolute % BigInt(100)).padStart(2, "0")}`;
}
const coverageLabels = { full: "Cobertura declarada del intervalo", partial: "Cobertura parcial", unknown: "Cobertura desconocida" };
export function DashboardState({ status }: { status: string }) {
  return <div className="empty-state" role="status"><strong>{status === "loading" ? "Cargando historial…" : status === "setup-required" ? "Se requiere preparar el historial." : status === "client-not-found" ? "No se encontró el cliente." : "El historial no está disponible."}</strong><p>{status === "setup-required" ? "El operador debe revisar y aplicar manualmente drizzle/0015_history_imports.sql en una entrega autorizada. Esta pantalla no ejecuta migraciones." : status === "loading" ? "Consultando evidencia y cobertura guardadas, sin llamadas a ARCA." : "Volvé a intentar más tarde. No se reemplazaron los datos faltantes por ceros."}</p><Link href="/clients">Ver clientes</Link></div>;
}
function Totals({ period }: { period: DashboardPeriod }) {
  return period.totals.length ? <ul className={styles.totals}>{period.totals.map(total => <li key={total.currency}>{money(total.totalCentavos, total.currency)}</li>)}</ul> : <span>Sin evidencia monetaria</span>;
}
function PeriodCard({ title, period }: { title: string; period: DashboardPeriod }) {
  return <section className={`surface ${styles.card}`}><h3>{title}</h3><p>{period.from} a {period.to}</p><Totals period={period} /><p>{period.documentCount} comprobantes observados · Último: {period.lastDocumentDate ?? "Sin documentos"}</p><strong>{coverageLabels[period.coverage]}</strong><p>Días cubiertos: {period.covered.map(range => `${range.from} a ${range.to}`).join("; ") || "Ninguno declarado"}</p><p>Sin cobertura conocida: {period.uncovered.map(range => `${range.from} a ${range.to}`).join("; ") || "Sin huecos en este intervalo"}</p></section>;
}
function MonthlyChart({ months }: { months: DashboardPeriod[] }) {
  const currencies = [...new Set(months.flatMap(month => month.totals.map(total => total.currency)))];
  return <section aria-labelledby="monthly-title"><h2 id="monthly-title">Evolución mensual observada</h2><p>Créditos restan; débitos suman. No se convierten ni se suman monedas distintas.</p>{currencies.map(currency => {
    const values = months.map(month => month.totals.find(total => total.currency === currency)?.totalCentavos ?? 0);
    const maximum = Math.max(1, ...values.map(value => Math.abs(value)));
    return <figure key={currency} className={styles.chart}><figcaption>{currency} · importes netos observados; faltantes no equivalen a cero certificado</figcaption><svg viewBox="0 0 600 210" role="img" aria-label={`Totales mensuales ${currency}. Valores y cobertura en la tabla siguiente.`}><line x1="0" y1="100" x2="600" y2="100" stroke="currentColor" />{months.map((month, index) => {
      const value = values[index] ?? 0; const height = Math.abs(value) / maximum * 85;
      return <g key={month.from}><rect x={index * 50 + 10} y={value < 0 ? 100 : 100 - height} width="30" height={height} fill="currentColor"><title>{month.from.slice(0, 7)}: {money(value, currency)} · {coverageLabels[month.coverage]}</title></rect><text x={index * 50 + 25} y="205" textAnchor="middle" fontSize="9">{month.from.slice(5, 7)}</text></g>;
    })}</svg></figure>;
  })}<div className={styles.tableWrap}><table className={styles.table}><caption>Datos mensuales y cobertura (intervalos inclusivos)</caption><thead><tr><th scope="col">Mes / intervalo</th><th scope="col">Importes netos</th><th scope="col">Cantidad</th><th scope="col">Último comprobante</th><th scope="col">Cobertura / días desconocidos</th></tr></thead><tbody>{months.map(month => <tr key={month.from}><th scope="row">{month.from} a {month.to}</th><td><Totals period={month} /></td><td>{month.documentCount}</td><td>{month.lastDocumentDate ?? "Sin documentos"}</td><td>{coverageLabels[month.coverage]}<br />{month.uncovered.map(range => `${range.from} a ${range.to}`).join("; ")}</td></tr>)}</tbody></table></div></section>;
}
export function ClientOverview({ dashboard }: { dashboard: ClientDashboard }) {
  const { metrics } = dashboard;
  return <><p>Corte al {dashboard.asOf} · Producción · Evidencia conciliada. Los importes observados no certifican historia completa.</p>{metrics ? <div className={styles.grid}><PeriodCard title="Mes actual" period={metrics.currentMonth} /><PeriodCard title="Últimos 12 meses calendario" period={metrics.rolling12} /></div> : null}</>;
}
export function ClientMonthlyHistory({ dashboard }: { dashboard: ClientDashboard }) {
  return dashboard.metrics ? <MonthlyChart months={dashboard.metrics.months} /> : <div role="status" className="empty-state">Métricas no disponibles: {dashboard.warnings.join(", ")}. Revisá la evidencia; no se muestran ceros.</div>;
}
export function ClientProvenance({ dashboard }: { dashboard: ClientDashboard }) {
  const { sources } = dashboard;
  return <section className={`surface ${styles.card}`}><h2>Procedencia y actualización</h2>{sources ? <><p>Locales: {sources.localDocuments} · Importados: {sources.importedDocuments} · En ambas fuentes: {sources.bothDocuments} (no sumar las fuentes).</p><p>Actualización local: {sources.localUpdatedAt ?? "No disponible"} · Última importación: {sources.lastImportedAt ?? "No disponible"}</p></> : <p>Procedencia no disponible por advertencias de conciliación.</p>}<p>Escalas oficiales no configuradas</p><p>No se calcula un tope ni saldo restante sin fuente oficial y vigencia.</p></section>;
}
function ClientImportHistory({ dashboard }: { dashboard: ClientDashboard }) {
  return <section aria-labelledby="imports-title"><h2 id="imports-title">Historial de importaciones</h2>{dashboard.imports.length ? <ul className={styles.history}>{dashboard.imports.map(receipt => <li className={`surface ${styles.card}`} key={receipt.id}><strong>Recibo {receipt.id}</strong><p>CUIT emisor: {receipt.issuerCuit} · Confirmado: {receipt.createdAt}</p><p>{receipt.from} a {receipt.to} · {receipt.coverageDeclared ? "Todos los tipos y puntos de venta declarados" : "Sin cobertura declarada"}</p><p>{receipt.documentCount} documentos · {receipt.newCount} nuevos · {receipt.matchedCount} coincidentes al confirmar</p></li>)}</ul> : <p>Sin importaciones confirmadas.</p>}</section>;
}
export function ClientSummary({ dashboard }: { dashboard: ClientDashboard }) {
  return <div className={styles.stack}><ClientOverview dashboard={dashboard} /><ClientMonthlyHistory dashboard={dashboard} /><ClientProvenance dashboard={dashboard} /><ClientImportHistory dashboard={dashboard} /></div>;
}
export function PortfolioView({ result }: { result: PortfolioDashboardResult }) {
  if (result.status !== "ready") return <DashboardState status={result.status} />;
  return <><p className="lede">Cartera al {result.asOf}. Importes observados por cliente y moneda; no certifican historia completa.</p>{result.clients.length ? <div className={styles.grid}>{result.clients.map(dashboard => <article key={dashboard.client.id} className={`surface ${styles.card}`}><h2><Link href={`/clients/${dashboard.client.id}`}>{dashboard.client.razonSocial}</Link></h2><p>CUIT {dashboard.client.cuit} · Producción</p>{dashboard.metrics ? <><h3>Últimos 12 meses</h3><p>{dashboard.metrics.rolling12.from} a {dashboard.metrics.rolling12.to}</p><Totals period={dashboard.metrics.rolling12} /><p>{dashboard.metrics.rolling12.documentCount} comprobantes · Último: {dashboard.metrics.rolling12.lastDocumentDate ?? "Sin documentos"}</p><p>{coverageLabels[dashboard.metrics.rolling12.coverage]}</p><h3>Mes actual</h3><Totals period={dashboard.metrics.currentMonth} /><p>{dashboard.metrics.currentMonth.documentCount} comprobantes · {coverageLabels[dashboard.metrics.currentMonth.coverage]}</p></> : <p role="status">Métricas no disponibles: {dashboard.warnings.join(", ")}</p>}<p>Última importación: {dashboard.sources?.lastImportedAt ?? "No disponible"}</p><Link href={`/clients/${dashboard.client.id}#history-import`}>Importar historial XLSX</Link></article>)}</div> : <div className="empty-state">No hay clientes registrados. <Link href="/clients">Registrar empresa</Link></div>}</>;
}
