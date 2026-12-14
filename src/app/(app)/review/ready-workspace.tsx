"use client";

import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell, TableCaption } from "@/components/ui/table";
import type { ReviewInvoiceRow } from "@/lib/review/read-model";
import type { ReviewPageResult } from "@/lib/review/pagination";
import { reviewHref } from "@/lib/review/query";
import type { ReviewQueue } from "./workbench-state";
import { conceptLabel } from "./excel-details";
import EmissionControls from "./emission-controls";
import styles from "./ready-workspace.module.css";

const money = (amount: number) => new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" }).format(amount / 100);
const recipient = (row: ReviewInvoiceRow) => row.recipientMode === "consumer_final" ? "Consumidor Final" : row.fields.name || "Destinatario identificado";
const queues: { value: ReviewQueue; label: string }[] = [{ value: "pending", label: "Por revisar" }, { value: "reviewed", label: "Revisados" }, { value: "ready", label: "Pendientes de facturar" }, { value: "processing", label: "Procesando" }, { value: "problems", label: "Con problemas" }, { value: "rejected", label: "Rechazados" }, { value: "history", label: "Historial" }];
interface Props {
  rows: ReviewInvoiceRow[];
  row?: ReviewInvoiceRow;
  batchId?: string;
  pagination?: ReviewPageResult;
  environment?: "production" | "homologacion";
  select: (id: string) => void;
  changeQueue: (queue: ReviewQueue) => void;
}
export default function ReadyWorkspace({ rows, row, batchId, pagination, environment, select, changeQueue }: Props) {
  const router = useRouter();
  const batchName = pagination?.batches.find(batch => batch.id === batchId)?.name ?? rows.find(item => item.batchId === batchId)?.batchName ?? batchId;
  const batchIssuer = rows.find(item => item.batchId === batchId);
  return <main className={`page-content ${styles.page}`}>
    <header className={styles.heading}><div><span className={styles.kicker}>PENDIENTES DE FACTURAR</span><h1>Facturas listas para emitir</h1><p className="lede">Aprobadas y en solo lectura. No necesitan otra revisión. Elegí una factura o solicitá la emisión del lote completo.</p></div><span className={styles.environment}>{environment === "homologacion" ? "Homologación · PRUEBA sin validez fiscal" : environment === "production" ? "Producción · emisión fiscal real" : "Entorno fiscal no disponible"}</span></header>
    <nav className={styles.navigation} aria-label="Bandejas de comprobantes">{queues.map(queue => <Button key={queue.value} variant="ghost" size="lg" aria-label={queue.label} aria-current={queue.value === "ready" ? "page" : undefined} onClick={() => changeQueue(queue.value)}>{queue.label}{pagination ? ` (${pagination.counts[queue.value]})` : ""}</Button>)}</nav>
    <section className={styles.batch} aria-label="Alcance del lote"><div><strong>{batchId ? `Lote: ${batchName}` : "Todos los lotes"}</strong><p>{batchId ? "Emitir lote incluye las facturas aprobadas que no se ven en esta página; se rechazará si falta aprobar alguna." : "Seleccioná una factura para emitirla individualmente. Abrí un lote para emitirlo completo."}</p><Link href="/batches">Ver lotes</Link></div>{batchId && <EmissionControls kind="batch" id={batchId} environment={environment} context={{ batch: batchName, issuer: batchIssuer?.razonSocial, issuerCuit: batchIssuer?.issuerCuit, pointOfSale: batchIssuer?.ptoVta }} ready={rows.length > 0 || (pagination?.counts.ready ?? 0) > 0} />}</section>
    <div className={styles.workspace}>
      <section className={styles.list} aria-label="Facturas aprobadas"><h2>Elegí una factura</h2><Table><TableCaption>{rows.length} factura(s) visible(s). Los importes y filas de esta página no representan el total del lote.</TableCaption><TableHeader><TableRow><TableHead>Destinatario / fecha</TableHead><TableHead>Importe (ARS)</TableHead><TableHead>Selección</TableHead></TableRow></TableHeader><TableBody>{rows.map(item => <TableRow key={item.rowId} data-state={row?.rowId === item.rowId ? "selected" : undefined}><TableCell><strong>{recipient(item)}</strong><small>{item.fields.date} · {item.razonSocial}</small>{item.source && <small>{item.source.externalReference}</small>}</TableCell><TableCell className={styles.amount}>{money(item.fields.amount)}</TableCell><TableCell><Button variant="outline" size="lg" aria-label={`Seleccionar ${recipient(item)} · ${item.fields.date} · ${money(item.fields.amount)}`} aria-pressed={row?.rowId === item.rowId} onClick={() => select(item.rowId)}>Seleccionar</Button></TableCell></TableRow>)}</TableBody></Table>
        {!rows.length && <div className={styles.empty}><h3>No hay facturas listas en esta selección</h3><p>Si ya solicitaste la emisión, consultá Procesando o Con problemas. Para otras facturas, cambiá de bandeja o abrí otro lote.</p><Button variant="ghost" size="lg" onClick={() => router.refresh()}>Actualizar estado</Button><Link href="/review?status=processing">Ver procesamiento</Link></div>}
        {pagination && <nav className={styles.pagination} aria-label="Paginación de facturas"><span>Página {pagination.page} de {pagination.pageCount}</span>{pagination.page > 1 && <Link href={reviewHref(pagination.query, { page: pagination.page - 1, selected: "", ticket: "" })}>Anterior</Link>}{pagination.page < pagination.pageCount && <Link href={reviewHref(pagination.query, { page: pagination.page + 1, selected: "", ticket: "" })}>Siguiente</Link>}</nav>}
      </section>
      {row && <section className={styles.summary} aria-label="Factura seleccionada"><span className={styles.kicker}>FACTURA SELECCIONADA · APROBADA</span><h2>{recipient(row)}</h2><p className={styles.total}>{money(row.fields.amount)}</p><dl>
        <dt>Empresa emisora</dt><dd>{row.razonSocial}<small>CUIT {row.issuerCuit} · Punto de venta {String(row.ptoVta).padStart(4, "0")}</small></dd>
        <dt>Destinatario fiscal</dt><dd>{recipient(row)}<small>{row.recipientMode === "consumer_final" ? "Sin identificar · documento 99 / 0" : `CUIT ${row.cuit ?? "No disponible"}`}</small></dd>
        {row.recipientMode === "consumer_final" && row.fields.name && <><dt>Nombre de referencia</dt><dd>{row.fields.name}</dd></>}
        <dt>Fecha del comprobante</dt><dd>{row.fields.date}</dd>
        <dt>IVA de venta</dt><dd>{row.taxRate === null ? "No corresponde" : `${row.taxRate}%`}</dd>
        <dt>Condición del emisor</dt><dd>{row.issuerCondition}</dd>
        {row.source && <><dt>Concepto</dt><dd>{conceptLabel(row.source.data.concept)}</dd><dt>Descripción</dt><dd>{row.source.data.description}</dd><dt>Cantidad × precio unitario</dt><dd>{row.source.data.quantity} × {money(row.source.data.unitPriceCentavos)}</dd>{row.source.data.concept !== 1 && <><dt>Período de servicio</dt><dd>{row.source.data.serviceFrom} — {row.source.data.serviceTo}</dd><dt>Vencimiento de pago</dt><dd>{row.source.data.paymentDue}</dd></>}</>}
      </dl><details className={styles.provenance}><summary>Origen y referencia</summary>{row.source ? <p>{row.source.fileName} · Fila {row.source.fileRow}<br />Referencia: {row.source.externalReference}<br />Revisión de datos: {row.source.revision}. Archivo original conservado.</p> : <p>Ticket original · <Link href={`/review?ticket=${encodeURIComponent(row.rowId)}`}>Ver comprobante de origen</Link></p>}</details>
      <div className={styles.issue}><EmissionControls kind="invoice" id={row.invoiceId} environment={environment} context={{ issuer: row.razonSocial, issuerCuit: row.issuerCuit, pointOfSale: row.ptoVta, recipient: recipient(row), recipientCuit: row.recipientMode === "identified" ? row.cuit : null, amount: money(row.fields.amount), date: row.fields.date, batch: row.batchName }} ready /></div></section>}
    </div>
  </main>;
}
