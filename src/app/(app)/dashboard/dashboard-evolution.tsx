import React from "react";
import type { DashboardEvolutionModel } from "@/lib/dashboard/evolution";
import { money } from "./presentation";
import styles from "./dashboard-evolution.module.css";

const coverageLabels = { full: "Cobertura declarada del intervalo", partial: "Cobertura parcial", unknown: "Cobertura desconocida" };

export function DashboardEvolution({ model }: { model: DashboardEvolutionModel }) {
  const currencies = [...new Set(model.months.flatMap(month => month.finance.status === "ready" ? month.finance.totals.map(total => total.currency) : []))].sort();
  function valueFor(month: DashboardEvolutionModel["months"][number], currency: string): number | null {
    if (month.finance.status !== "ready") return null;
    return month.finance.totals.find(total => total.currency === currency)?.totalCentavos ?? (month.finance.coverage === "full" ? 0 : null);
  }
  return <section className={styles.section} aria-labelledby="dashboard-evolution-title">
    <header className={styles.heading}><div><h2 id="dashboard-evolution-title">Evolución de facturación</h2><p>Comprobantes observados · últimos 6 meses</p></div><span className={styles.legend}>Total observado</span></header>
    {!model.months.length ? <p role="status">Evolución no disponible. No se reemplazan datos faltantes por ceros.</p> : <>
      {currencies.map(currency => {
        const values = model.months.map(month => valueFor(month, currency));
        const maximum = Math.max(1, ...values.map(value => Math.max(value ?? 0, 0))) * 1.18;
        const minimum = Math.min(0, ...values.map(value => value ?? 0));
        const range = maximum - minimum;
        const zero = 24 + maximum / range * 153;
        const shortMonth = new Intl.DateTimeFormat("es-AR", { month: "short", timeZone: "UTC" });
        return <figure className={styles.figure} key={currency}>
          <figcaption>{currency} · Importes netos observados</figcaption>
          <div className={styles.chart}><svg viewBox="0 0 660 220" role="img" aria-label={`Evolución mensual ${currency}; valores exactos y cobertura en Ver datos y cobertura.`}>
            {[24, 75, 126, 177].map(y => <g key={y}><line x1="62" y1={y} x2="635" y2={y} className={styles.guide} /><text x="50" y={y + 3} textAnchor="end">{new Intl.NumberFormat("es-AR", { notation: "compact", maximumFractionDigits: 1 }).format((maximum - (y - 24) / 153 * range) / 100)}</text></g>)}
            <line x1="62" y1={zero} x2="635" y2={zero} className={styles.baseline} />
            {model.months.map((month, index) => {
              const value = values[index] ?? null;
              const x = 96 + index * 96;
              const height = value === null ? 0 : Math.abs(value) / range * 153;
              return <g key={month.month}>
                {value === null ? <text x={x + 17} y={zero - 5} textAnchor="middle" className={styles.gap}>—<title>{`${month.month}: Sin evidencia monetaria`}</title></text> : <rect x={x} y={value < 0 ? zero : zero - height} width="34" height={height} rx="5" data-sign={value < 0 ? "negative" : value === 0 ? "zero" : "positive"} className={styles.bar}><title>{`${month.month}: ${money(value, currency)}`}</title></rect>}
                <text x={x + 17} y="202" textAnchor="middle">{shortMonth.format(new Date(`${month.month}-01T12:00:00Z`)).replace(".", "")}</text>
              </g>;
            })}
          </svg></div>
        </figure>;
      })}
      {!currencies.length ? <p>Sin evidencia monetaria para graficar.</p> : null}
      <p className={styles.foot}>Los períodos sin información no representan facturación cero.</p>
      <details className={styles.details}><summary>Ver datos y cobertura</summary><p>Últimos seis meses al corte actual {model.asOf ?? "no disponible"} · Buenos Aires. Evidencia local e importada conciliada, sin separar fuentes ni convertir monedas.</p><p>Importes netos observados: los créditos restan. Los huecos no representan facturación cero. Cada moneda tiene su propia escala; el mes seleccionado no cambia esta ventana.</p><div className={styles.tableWrap}><table className={styles.table}>
        <caption>Importes mensuales observados y cobertura · intervalos inclusivos</caption>
        <thead><tr><th scope="col">Mes / intervalo</th>{currencies.map(currency => <th scope="col" key={currency}>{currency}</th>)}<th scope="col">Comprobantes</th><th scope="col">Cobertura</th></tr></thead>
        <tbody>{model.months.map(month => <tr key={month.month}>
          <th scope="row">{month.month}-01 a {month.to}</th>
          {currencies.map(currency => { const value = valueFor(month, currency); return <td key={currency}>{value === null ? "Sin evidencia monetaria" : money(value, currency)}</td>; })}
          <td>{month.finance.status === "ready" ? month.finance.documentCount : "Sin información"}</td>
          <td>{month.finance.status === "ready" ? coverageLabels[month.finance.coverage] : "Métricas no disponibles"}{month.finance.status === "ready" && !month.finance.totals.length ? " · Sin evidencia monetaria" : null}</td>
        </tr>)}</tbody>
      </table></div></details>
    </>}
  </section>;
}
