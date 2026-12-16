import React from "react";
import { isCreditNoteCbteTipo } from "@/domain/policy";
import Link from "next/link";
import { AppSelect } from "@/components/ui/app-select";
import { requireAccountantSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { listClients } from "@/lib/clients/clients";
import { recentBatches, salesLedger, type Entry } from "@/lib/reports/ledger";
import { filterSales, recipient, recipientKey } from "@/lib/reports/filter";
import { breakdown, displayAmount, rateLabel } from "@/lib/reports/sales";
import { documentNames } from "@/lib/reports/workbook";
import { ReportDownload } from "../report-download";
import styles from "./reports.module.css";

export const dynamic = "force-dynamic";

function Summary({ rows, title, renderLabel }: { rows: ReturnType<typeof breakdown>; title: string; renderLabel?: (key:string) => React.ReactNode }) {
  return <div className="table-wrap" role="region" tabIndex={0} aria-label={title}>
    <table><thead><tr>{[title, "Moneda", "Cantidad", "Neto", "IVA", "Total"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.currency + row.label}><th scope="row">{renderLabel?.(row.label) ?? row.label}</th><td>{row.currency}</td><td>{row.count}</td>
        <td>{displayAmount(row.net)}</td><td>{displayAmount(row.vat)}</td><td>{displayAmount(row.total)}</td></tr>)}</tbody>
    </table>
  </div>;
}

function Detail({ row, company }: { row: Entry; company: string }) {
  const d = row.detail;
  const pdf = d && d.expiry && ("id" in d ? "/api/comprobantes/" + d.id + "/pdf?empresaId=" + company :
    d.name && d.recipient != null && d.condition != null && d.docType != null ? "/api/invoices/" + d.invoice + "/pdf" : null);
  const amount = (value: number | null) => displayAmount(value !== null && isCreditNoteCbteTipo(row.documentType) ? -Math.abs(value) : value);
  return <details><summary>Ver detalle</summary>
    <p>CUIT emisor {row.issuerCuit} · {d ? "Emitido" : "Importado"} · Producción</p>
    <p>CAE {row.authorizationCode ?? "sin datos"} · Vencimiento {d?.expiry ?? "sin datos"}</p>
    <p>Condición IVA del destinatario (código) {d?.condition ?? "sin datos"}</p>
    <p>Neto {amount(row.net)} · IVA {amount(row.vat)}</p>
    {d && "concept" in d && <p>Concepto {d.concept} · Tributos {amount(d.taxes)} · Exento {amount(d.exempt)}</p>}
    {d?.rowNumber && <p>Fila Excel {d.rowNumber}</p>}
    <div className={styles.links}>
      {d?.ticket && d.batch && <Link href={"/review?ticket=" + d.ticket}>Ticket original</Link>}
      {d?.batch && <Link href={"/review?batch=" + d.batch}>{d.batchName}</Link>}
      {pdf && <a href={pdf}>Descargar PDF</a>}
    </div>
  </details>;
}

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAccountantSession();
  const db = getDb();
  const params = await searchParams;
  if (Object.values(params).some(Array.isArray)) return <main className="page-content"><Link href="/reports">Restablecer filtros repetidos</Link></main>;
  const p = params as Record<string,string>;
  const companies = await listClients(db);
  const owner = companies.find(c => c.id === p.company);
  const batches = owner ? await recentBatches(db, owner.id) : [];
  const batch = batches.find(b => b.id === p.batch);
  let rows: Entry[] = [];
  let error = "";
  try {
    if (p.company && !owner || p.batch && !batch) throw new RangeError();
    if (owner) rows = filterSales(await db.transaction(tx => salesLedger(tx, owner.id),
      { isolationLevel: "repeatable read", accessMode: "read only" }), p);
  } catch (cause) {
    if (!(cause instanceof RangeError)) console.error("Sales report unavailable");
    error = cause instanceof RangeError ? "Revisá la empresa, el lote y los rangos seleccionados." : "No se pudieron verificar las ventas de esta empresa.";
  }
  const query = new URLSearchParams(p).toString();
  const filtered = ["q", "recipient", "month", "year", "from", "to", "pos", "min", "max", "type", "status", "batch", "person"].some(key => p[key]?.trim());
  const href = (overrides: Record<string,string>) => "/reports?" + new URLSearchParams({...p, page:"1", ...overrides});
  const pages = Math.ceil(rows.length / 25);
  const page = Math.max(1, Math.min(pages, Math.floor(Number(p.page)) || 1));
  const identities = new Map<string, string>();
  const recipients = breakdown(rows, row => {
    const d = row.detail;
    if (!d || d.docType === 99 || !d.recipient) return recipient(row);
    const key = recipientKey(row);
    if (!identities.has(key) || d.name) identities.set(key, recipient(row));
    return key;
  }).sort((a,b) => b.count - a.count || a.label.localeCompare(b.label));
  const directoryPages = Math.ceil(recipients.length / 25);
  const directory = Math.max(1, Math.min(directoryPages, Math.floor(Number(p.directory)) || 1));
  return <main className={`page-content ${styles.reports}`}>
    <header><h1>Reportes de ventas</h1><p className="lede">Producción · Comprobantes emitidos e históricos importados. Los filtros se aplican en conjunto.</p></header>
    {!companies.length ? <div className="empty-state">
      <strong>Todavía no hay empresas registradas.</strong>
      <p>Agregá una empresa para consultar sus ventas.</p>
      <Link href="/clients">Ir a Clientes</Link>
    </div> : <form className={styles.filters}>
      <label>Empresa emisora<AppSelect name="company" required defaultValue={owner?.id} options={[
        { value:"", label:"Seleccioná una empresa" }, ...companies.map(c => ({ value:c.id, label:c.razonSocial + " · " + c.cuit })),
      ]}/></label>
      <button>Consultar empresa</button>
    </form>}
    {!!companies.length && !owner && !error && <p className="empty-state" role="status">Seleccioná una empresa para consultar sus ventas y descargar el reporte en Excel.</p>}
    {owner && <form className={styles.filters} key={query}>
      <input type="hidden" name="company" value={owner.id}/>
      {([["q","Buscar","search"],["recipient","Destinatario o CUIT","search"],["month","Mes","month"],["year","Año","number"],
        ["from","Desde","date"],["to","Hasta","date"],["pos","Punto de venta","number"],["min","Importe mínimo","text"],["max","Importe máximo","text"]] as const)
        .map(([name,label,type]) => <label key={name}>{label}<input name={name} type={type} defaultValue={p[name]}/></label>)}
      <label>Tipo<AppSelect name="type" defaultValue={p.type} options={[{value:"", label:"Todos"}, ...Object.entries(documentNames).map(([value,label]) => ({value,label}))]}/></label>
      <label>Origen<AppSelect name="status" defaultValue={p.status} options={[{value:"",label:"Todos"}, {value:"issued",label:"Emitido localmente"}, {value:"imported",label:"Solo importado"}]}/></label>
      <label>Lote<AppSelect name="batch" defaultValue={batch?.id} options={[{value:"",label:"Todos"}, ...batches.map(b => ({value:b.id,label:b.name}))]}/></label>
      <button>Aplicar filtros</button><Link href={"/reports?company=" + owner.id}>Limpiar filtros</Link>
    </form>}
    {batch && <div className={styles.links}>Lote {batch.name}<Link href={"/review?batch=" + batch.id}>Ver pendientes del lote</Link></div>}
    {p.person && <p>Historial de {identities.get(p.person) ?? p.person} · <Link href={href({person:""})}>Ver todos los destinatarios</Link></p>}
    {error ? <p role="alert">{error}</p> : owner && (!rows.length ? <div className="empty-state" role="status">
      {filtered ? <>
        <strong>Sin ventas para esta selección.</strong>
        <p>Probá otro período o ajustá los filtros.</p>
        <Link href={"/reports?company=" + owner.id}>Ver todas las ventas de {owner.razonSocial}</Link>
      </> : <>
        <strong>Todavía no hay ventas de {owner.razonSocial}.</strong>
        <p>Acá aparecerán los comprobantes emitidos en producción y las ventas históricas importadas.</p>
        <Link href="/invoices">Consultar comprobantes</Link>
      </>}
    </div> : <>
      <h2>{owner.razonSocial} · {rows.length} comprobantes</h2>
      <Summary title="Ventas" rows={breakdown(rows, () => "Total")}/>
      <p>Si falta un desglose, no se informa el subtotal correspondiente. Los importes se agrupan por moneda.</p>
      <ReportDownload sales key={query} query={query} label="Excel de la selección"/>
      <details><summary>Por tipo de comprobante</summary><Summary title="Tipo" rows={breakdown(rows, r => documentNames[r.documentType]!)}/></details>
      <details><summary>Por alícuota de IVA</summary><Summary title="Alícuota" rows={breakdown(rows, ({detail}) =>
        rateLabel(detail && "items" in detail ? detail.items : undefined, detail?.rate ?? null))}/></details>
      <details open={!!p.directory}><summary>Destinatarios frecuentes</summary>
        <Summary title="Destinatario" rows={recipients.slice((directory-1)*25,directory*25)}
          renderLabel={key => <Link href={href({person:key, order:"date", dir:"desc"})}>{identities.get(key) ?? key}</Link>}/>
        {directoryPages > 1 && <nav className={styles.links} aria-label="Páginas de destinatarios">
          {directory > 1 && <Link href={href({directory:String(directory-1)})}>Destinatarios anteriores</Link>}
          Página {directory} de {directoryPages}
          {directory < directoryPages && <Link href={href({directory:String(directory+1)})}>Destinatarios siguientes</Link>}
        </nav>}
        <p>Elegí un destinatario para consultar sus últimas ventas. Consumidor final y Sin datos agrupan registros sin identificación individual.</p>
      </details>
      <div className="table-wrap" role="region" tabIndex={0} aria-label="Historial de ventas"><table>
        <thead><tr>{([["date","Fecha"],["number","Comprobante"],["recipient","Destinatario"],["total","Total"]] as const).map(([order,label]) =>
          <th key={order} scope="col"><Link href={href({order,dir:p.order === order && p.dir === "asc" ? "desc" : "asc"})}>{label}</Link></th>)}<th scope="col">Documentación</th></tr></thead>
        <tbody>{rows.slice((page-1)*25,page*25).map(row => <tr key={row.fiscalKey}>
          <td>{row.date}</td><td>{documentNames[row.documentType]} · {row.pointOfSale}-{row.documentNumber}</td><td>{recipient(row)}</td>
          <td>{row.currency} {displayAmount(row.signedTotalCentavos)}</td><td><Detail row={row} company={owner.id}/></td>
        </tr>)}</tbody>
      </table></div>
      <nav className={styles.links} aria-label="Páginas de ventas">
        {page > 1 && <Link href={href({page:String(page-1)})}>Anterior</Link>}
        Página {page} de {pages}
        {page < pages && <Link href={href({page:String(page+1)})}>Siguiente</Link>}
      </nav>
    </>)}
  </main>;
}
