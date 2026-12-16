import React from "react";
import Link from "next/link";
import { ArrowRight, Download, ExternalLink, Files } from "lucide-react";
import { listReservedAttempts } from "@/lib/invoices/reconciliation";
import { ReservedAttempts } from "./reserved-attempts";
import { getDb } from "@/lib/db/client";
import { countApprovedComprobantes, listIssuedInvoices, listComprobanteTickets, listComprobanteBatches } from "@/lib/invoices/read-model";
import { formatCentavos } from "@/domain/money";
import ComprobantesList from "./comprobantes-list";
import styles from "./invoices.module.css";

/**
 * Invoices page — lists issued invoices (status, client, comprobante type,
 * number, CAE, amount) read from the DB, with a download-PDF link per row.
 * A NULL-CAE reservation still shows here, but its PDF link is hidden (the
 * server route enforces the "no CAE ⇒ not issued" rule regardless).
 */
export const dynamic = "force-dynamic";

export default async function InvoicesPage({ searchParams }: {searchParams?: Promise<{historyPage?: string}>}) {
  const db = getDb();
  const pageNumber = Number((await searchParams)?.historyPage);
  const page = Number.isSafeInteger(pageNumber) && pageNumber > 0 && pageNumber <= 1_000_000 ? pageNumber : 1;
  const history = await listIssuedInvoices(db, { limit:26, offset:(page-1)*25 });
  const rows = history.slice(0,25);
  const approvedCount = await countApprovedComprobantes(db);
  const attempts = await listReservedAttempts(db);
  const originalTickets = await listComprobanteTickets(db);
  const originalBatches = await listComprobanteBatches(db);

  return (
    <main className={`page-content ${styles.page}`}>
      <div className={`page-heading ${styles.heading}`}><div><h1>Facturas</h1><p className="lede">Consultá las facturas emitidas y descargá el PDF cuando esté disponible.</p></div><span className="count-badge">{approvedCount === 1 ? "1 comprobante aprobado" : `${approvedCount} comprobantes aprobados`}</span></div>
      <Link className={styles.quiet} href="/reports">Historial de ventas, destinatarios y reportes</Link>
      <ComprobantesList originalTickets={originalTickets} originalBatches={originalBatches} />
      {page > 1 && !rows.length ? <Link href="/invoices">Volver al inicio del historial</Link> : approvedCount === 0 && rows.length === 0 ? (
        <div className="empty-state"><strong>Todavía no hay facturas emitidas.</strong><p>Las facturas aparecerán acá una vez que se hayan emitido.</p><Link className={styles.primary} href="/review">Ir a revisión<ArrowRight size={16} aria-hidden="true" /></Link></div>
      ) : rows.length > 0 ? (
        <section className="page-section historical-invoices" aria-label="Históricos, solo lectura"><h2>Históricos, solo lectura</h2><p>Comprobantes del flujo anterior. No se importan ni se reenvían a ARCA.</p><div className="table-wrap" role="region" aria-label="Comprobantes históricos, solo lectura" tabIndex={0}><table>
          <thead>
            <tr>
              <th scope="col">Empresa emisora</th><th scope="col">Tipo</th><th scope="col">Número</th>
              <th scope="col">CAE</th>
              <th scope="col" className="numeric">Importe</th><th scope="col">Estado</th><th scope="col">PDF</th><th scope="col">Ticket</th><th scope="col">Lote</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.invoiceId}>
                <td>{r.razonSocial}</td>
                <td>{r.cbteTipo ?? "—"}</td>
                <td>{r.cbteNro ?? "—"}</td>
                <td>{r.cae ?? "—"}</td>
                <td className="numeric">
                  {r.importeTotalCentavos != null
                    ? formatCentavos(r.importeTotalCentavos)
                    : "—"}
                </td>
                <td>Histórico, solo lectura</td>
                <td>
                  {r.cae ? (
                    <Link className={styles.action} href={`/api/invoices/${r.invoiceId}/pdf`}>
                      <Download size={16} aria-hidden="true" />
                      Descargar PDF
                    </Link>
                  ) : (
                    "—"
                  )}
                </td>
                <td><Link className={styles.quiet} href={`/review?ticket=${encodeURIComponent(r.rowId)}`}><ExternalLink size={16} aria-hidden="true" />Ver ticket original</Link></td>
                <td><Link className={styles.quiet} href={`/review?batch=${encodeURIComponent(r.batchId)}`}><Files size={16} aria-hidden="true" />{r.batchName}</Link></td>
              </tr>
            ))}
          </tbody>
        </table></div>
        {(page > 1 || history.length > 25) && <nav className={styles.actionGroup} aria-label="Históricos">
          {page > 1 && <Link href={"/invoices?historyPage=" + (page-1)}>Anterior</Link>}
          Página {page}
          {history.length > 25 && <Link href={"/invoices?historyPage=" + (page+1)}>Siguiente</Link>}
        </nav>}
        </section>
      ) : null}
      <ReservedAttempts rows={attempts} enabled={process.env.ARCA_ENV === "homologacion"} />
    </main>
  );
}
