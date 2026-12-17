import React from "react";
import Link from "next/link";
import type { Db } from "@/lib/db/types";
import { recentBatches, salesLedger } from "@/lib/reports/ledger";
import { compareMonths, displayAmount } from "@/lib/reports/sales";

export async function companySummary(db: Db, company: string, month: string, asOf: string) {
  const [sales, batches] = await db.transaction(async tx => Promise.all([
    salesLedger(tx, company), recentBatches(tx, company).limit(3),
  ]), { isolationLevel: "repeatable read", accessMode: "read only" });
  const rows = compareMonths(sales.filter(row => row.date <= asOf), month);
  return <section className="page-section">
    <h2>Ventas de {month} · Producción</h2>
    <Link href={"/reports?company=" + company + "&month=" + month + "&to=" + asOf}>Ver reporte y destinatarios</Link>
    {rows.length ? <div className="table-wrap" role="region" tabIndex={0} aria-label="Comparación mensual">
      <table>
        <thead><tr>{["Moneda", "Cantidad", "Neto", "IVA", "Notas de crédito", "Notas de débito", "Total", "Mes anterior"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.currency}>
          <th scope="row">{row.currency}</th><td>{row.count}</td>
          {([ "net", "vat", "credits", "debits", "total", "previous" ] as const).map(key =>
            <td className="numeric" key={key}>{displayAmount(row[key])}</td>)}
        </tr>)}</tbody>
      </table>
    </div> : <p>Sin ventas registradas en estos dos meses.</p>}
    <p>Solo evidencia disponible hasta {asOf}. Las notas ya están incluidas en el total. Si falta algún desglose, se indica «Sin datos».</p>
    {batches.length > 0 && <nav aria-label="Lotes recientes"><strong>Lotes recientes</strong>
      <ul>{batches.map(batch => <li key={batch.id}><Link href={"/review?batch=" + batch.id}>{batch.name}</Link></li>)}</ul>
    </nav>}
  </section>;
}
