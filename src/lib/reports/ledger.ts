import { and, desc, eq, sql } from "drizzle-orm";
import { batches, clients, comprobantes as c, excelInvoiceRows, invoices as i, issuedInvoices as issued, ocrRows, photos } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { readHistoryEvidenceBatch } from "@/lib/history-import/evidence";
import { reviewIdempotencyKey } from "@/lib/emission/review-emission-service";

type Reader = Pick<Db, "select">;

export function recentBatches(db: Reader, company: string) {
  return db.select({ id: batches.id, name: batches.name }).from(batches)
    .where(eq(batches.clientId, company)).orderBy(desc(batches.createdAt), desc(batches.id));
}

export async function salesLedger(db: Reader, company: string) {
  const [owner] = await db.select({ cuit: clients.cuit }).from(clients).where(eq(clients.id, company));
  const snapshot = (await readHistoryEvidenceBatch(db, [company])).get(company);
  if (!owner || !snapshot || snapshot.warning || snapshot.documents.some(d => d.issuerCuit !== owner.cuit.replace(/[- ]/g, ""))) {
    throw new Error("Invalid sales evidence");
  }

  const origin = sql`replace(${reviewIdempotencyKey("{id}")}, '{id}', ${i.id}::text)`;
  const sources = db.select({
    invoiceId: sql<string>`${i.id}`.as("source_invoice"), batch: batches.id, batchName: batches.name,
    rowNumber: sql<number | null>`(${excelInvoiceRows.original}->>'row')::integer`.as("row_number"),
  }).from(i)
    .leftJoin(ocrRows, eq(i.ocrRowId, ocrRows.id))
    .leftJoin(photos, eq(ocrRows.photoId, photos.id))
    .leftJoin(excelInvoiceRows, and(eq(i.excelRowId, excelInvoiceRows.id), eq(excelInvoiceRows.clientId, company)))
    .innerJoin(batches, and(eq(batches.clientId, company), eq(batches.id, sql`coalesce(${photos.batchId}, ${excelInvoiceRows.batchId})`)))
    .where(eq(i.clientId, company)).as("sources");
  const source = {
    batch: sources.batch, batchName: sources.batchName, rowNumber: sources.rowNumber,
    name: i.receptorRazonSocial, rate: i.taxRate, ticket: i.ocrRowId, excel: i.excelRowId, invoice: i.id,
  };
  const modern = await db.select({
    ...source, id: c.id, issuer: c.emisorCuit, pos: c.ptoVta, type: c.cbteTipo, number: c.cbteNro,
    cae: c.cae, expiry: c.caeVto, net: c.importeNetoCentavos, vat: c.importeIvaCentavos,
    taxes: c.importeTributosCentavos, exempt: c.importeExentoCentavos, items: c.items, associated: c.comprobanteAsociadoId,
    recipient: c.docNro, docType: c.docTipo, condition: c.condicionIvaReceptor, concept: c.concepto,
  }).from(c).leftJoin(i, and(eq(i.clientId, company), eq(c.idempotencyKey, origin)))
    .leftJoin(sources, eq(sources.invoiceId, i.id))
    .where(and(eq(c.empresaId, company), eq(c.ambiente, "produccion"), eq(c.estado, "aprobado")));
  const legacy = await db.select({
    ...source, issuer: issued.cuit, pos: issued.ptoVta, type: issued.cbteTipo, number: issued.cbteNro,
    cae: issued.cae, expiry: issued.caeFchVto, net: i.importeNetoCentavos, vat: i.importeIvaCentavos,
    recipient: i.receptorDocNro, docType: i.receptorDocTipo, condition: i.condicionIvaReceptorId,
  }).from(issued).innerJoin(i, eq(i.id, issued.invoiceId))
    .leftJoin(sources, eq(sources.invoiceId, i.id))
    .where(and(eq(i.clientId, company), eq(i.status, "EMITTED"), eq(issued.environment, "production")));

  const originals = new Map(modern.map(row => [row.id, row]));
  for (const row of modern) {
    const original = row.associated && originals.get(row.associated);
    if (original && original.issuer === row.issuer && original.cae?.trim() &&
      original.docType === row.docType && original.recipient === row.recipient && !row.batch) {
      row.batch = original.batch;
      row.batchName = original.batchName;
      row.name ??= original.name;
    }
  }
  const details = new Map([...legacy, ...modern].filter(r => r.cae?.trim()).map(r => [
    ["produccion", r.issuer.replace(/[- ]/g, ""), r.pos, r.type, r.number, r.cae].join(":"), r,
  ]));
  return snapshot.documents.map(doc => {
    const detail = details.get(doc.fiscalKey + ":" + doc.authorizationCode);
    return { ...doc, detail, net: detail?.net ?? null, vat: detail?.vat ?? null };
  });
}

export type Entry = Awaited<ReturnType<typeof salesLedger>>[number];
