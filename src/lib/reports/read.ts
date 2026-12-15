import { eq, inArray } from "drizzle-orm";
import { isCreditNoteCbteTipo } from "@/domain/policy";
import { batchPdfCandidates } from "@/lib/batch-pdf/candidates";
import { batches, clients, comprobantes, invoices, issuedInvoices } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { readHistoryEvidenceBatch } from "@/lib/history-import/evidence";
import { documentNames, monthlySheets } from "./workbook";

type Reader = Pick<Db, "select">;

export async function batchReport(db: Reader, id: string) {
  const [batch] = await db.select({ name: batches.name, company: clients.razonSocial, cuit: clients.cuit })
    .from(batches).innerJoin(clients, eq(batches.clientId, clients.id)).where(eq(batches.id, id));
  if (!batch) return null;
  const ids = await batchPdfCandidates(db, id).orderBy(invoices.id);
  const current = await db.select({
    issuer: comprobantes.emisorCuit, environment: comprobantes.ambiente,
    date: comprobantes.fecha, type: comprobantes.cbteTipo, pos: comprobantes.ptoVta,
    number: comprobantes.cbteNro, cae: comprobantes.cae, expiry: comprobantes.caeVto,
    net: comprobantes.importeNetoCentavos, iva: comprobantes.importeIvaCentavos,
    exempt: comprobantes.importeExentoCentavos, taxes: comprobantes.importeTributosCentavos,
    total: comprobantes.importeTotalCentavos,
  }).from(comprobantes).where(inArray(comprobantes.id, ids.flatMap(row => row.comprobanteId ?? [])));
  const historical = await db.select({
    issuer: issuedInvoices.cuit, environment: issuedInvoices.environment,
    date: invoices.fechaEmision, type: issuedInvoices.cbteTipo, pos: issuedInvoices.ptoVta,
    number: issuedInvoices.cbteNro, cae: issuedInvoices.cae, expiry: issuedInvoices.caeFchVto,
    net: invoices.importeNetoCentavos, iva: invoices.importeIvaCentavos,
    total: issuedInvoices.importeTotalCentavos, currency: invoices.moneda,
  }).from(issuedInvoices).innerJoin(invoices, eq(invoices.id, issuedInvoices.invoiceId))
    .where(inArray(issuedInvoices.id, ids.flatMap(row => row.legacyId ?? [])));
  const documents = [...current, ...historical];
  const cuit = batch.cuit.replace(/[- ]/g, "");
  if (documents.some(doc => doc.issuer.replace(/[- ]/g, "") !== cuit || !doc.cae?.trim())) {
    return { conflict: true };
  }
  documents.sort((a, b) =>
    a.pos - b.pos || a.type - b.type ||
    (a.number ?? Infinity) - (b.number ?? Infinity) ||
    (a.environment ?? "").localeCompare(b.environment ?? "") ||
    (a.cae ?? "").localeCompare(b.cae ?? "")
  );
  const rows = documents.map(doc => {
    const sign = isCreditNoteCbteTipo(doc.type) ? -1 : 1;
    const amount = (cents: number | null) => cents === null ? null : sign * cents / 100;
    return {
      Empresa: batch.company, CUIT: doc.issuer, Lote: batch.name,
      Entorno: doc.environment === "homologacion" ? "Homologación" : doc.environment ? "Producción" : "Sin registrar",
      Fecha: doc.date, Tipo: doc.type, Comprobante: documentNames[doc.type] ?? null,
      "Punto de venta": doc.pos, Número: doc.number,
      CAE: doc.cae, "Vencimiento CAE": doc.expiry, Moneda: "currency" in doc ? doc.currency : "PES",
      Neto: amount(doc.net), IVA: amount(doc.iva), Exento: "exempt" in doc ? amount(doc.exempt) : null,
      Tributos: "taxes" in doc ? amount(doc.taxes) : null, Total: amount(doc.total),
    };
  });
  if (!rows.length) return null;
  const name = batch.name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^a-zA-Z0-9]+/g, "-")
    .slice(0, 90).replace(/^-+|-+$/g, "") || id;
  return { filename: "lote-" + cuit + "-" + name + ".xlsx", sheets: [{ name: "Comprobantes", rows }] };
}

export async function monthlyReport(db: Reader, id: string, month: string) {
  const [company] = await db.select({ name: clients.razonSocial, cuit: clients.cuit }).from(clients).where(eq(clients.id, id));
  if (!company) return null;
  const snapshot = (await readHistoryEvidenceBatch(db, [id])).get(id);
  if (snapshot?.warning) return { conflict: true };
  const documents = snapshot?.documents.filter(doc => doc.date.startsWith(month + "-"));
  if (!documents?.length) return null;
  const cuit = company.cuit.replace(/[- ]/g, "");
  if (documents.some(doc => doc.issuerCuit !== cuit)) return { conflict: true };
  return { filename: "resumen-" + cuit + "-" + month + ".xlsx", sheets: monthlySheets(company.name, month, documents) };
}
