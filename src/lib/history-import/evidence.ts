import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/db/types";
import { clients, comprobantes, historyFiscalEvidence, invoices, issuedInvoices } from "@/lib/db/schema";
import type { HistoryCurrency, HistoryDocumentType, NormalizedHistoryDocument } from "./contract";
import { reconcileHistoryDocuments } from "./parser";

export type HistoryReader = Pick<Db, "select">;

function documentType(value: number): HistoryDocumentType {
  switch (value) {
    case 1: case 2: case 3: case 6: case 7: case 8: case 11: case 12: case 13: return value;
    default: throw new Error("INVALID_LOCAL_EVIDENCE");
  }
}
function currency(value: string | null): HistoryCurrency {
  if (value === "PES" || value === "DOL") return value;
  throw new Error("INVALID_LOCAL_EVIDENCE");
}
interface FiscalRecord {
  issuerCuit: string;
  pointOfSale: number;
  documentType: number;
  documentNumber: number;
  date: string | null;
  currency: string | null;
  totalCentavos: number;
  exchangeRate: string | null;
  authorizationCode: string | null;
}
function normalize(record: FiscalRecord): NormalizedHistoryDocument {
  const issuerCuit = record.issuerCuit.replace(/[- ]/g, "");
  const type = documentType(record.documentType);
  const money = currency(record.currency);
  if (!/^\d{11}$/.test(issuerCuit) || !record.date || !/^\d{4}-\d{2}-\d{2}$/.test(record.date) || !Number.isSafeInteger(record.totalCentavos) || record.totalCentavos < 0 || !Number.isSafeInteger(record.documentNumber) || record.documentNumber < 1 || record.documentNumber > 99999999 || !Number.isInteger(record.pointOfSale) || record.pointOfSale < 1 || record.pointOfSale > 99999) throw new Error("INVALID_LOCAL_EVIDENCE");
  const rawRate = record.exchangeRate;
  if (!rawRate || !/^\d{1,9}(?:\.\d{1,10})?$/.test(rawRate) || !/[1-9]/.test(rawRate)) throw new Error("INVALID_LOCAL_EVIDENCE");
  const [whole = "", fraction = ""] = rawRate.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  const exchangeRate = `${whole.replace(/^0+(?=\d)/, "")}${trimmed ? `.${trimmed}` : ""}`;
  if (money === "PES" && exchangeRate !== "1") throw new Error("INVALID_LOCAL_EVIDENCE");
  return { ...record, issuerCuit, documentType: type, date: record.date, currency: money, exchangeRate, environment: "produccion", fiscalKey: `produccion:${issuerCuit}:${record.pointOfSale}:${type}:${record.documentNumber}`, signedTotalCentavos: [3, 8, 13].includes(type) ? -record.totalCentavos : record.totalCentavos };
}

export interface HistoryEvidenceSnapshot {
  documents: NormalizedHistoryDocument[];
  importedKeys: string[];
  localKeys: string[];
  localUpdatedAt: Date | null;
  warning: "INVALID_LOCAL_EVIDENCE" | "CONFLICTING_IDENTITY" | null;
}

async function loadSnapshots(db: HistoryReader, clientIds: readonly string[]): Promise<Map<string, HistoryEvidenceSnapshot>> {
  const snapshots = new Map<string, HistoryEvidenceSnapshot>();
  if (!clientIds.length) return snapshots;
  const owners = await db.select({ id: clients.id, cuit: clients.cuit }).from(clients).where(inArray(clients.id, [...clientIds]));
  const issuers = new Map(owners.map(row => [row.id, row.cuit.replace(/[- ]/g, "")]));
  for (const owner of owners) snapshots.set(owner.id, { documents: [], importedKeys: [], localKeys: [], localUpdatedAt: null, warning: null });
  const imported = await db.select({ clientId: historyFiscalEvidence.clientId, issuerCuit: historyFiscalEvidence.issuerCuit, pointOfSale: historyFiscalEvidence.pointOfSale, documentType: historyFiscalEvidence.documentType, documentNumber: historyFiscalEvidence.documentNumber, date: historyFiscalEvidence.date, currency: historyFiscalEvidence.currency, totalCentavos: historyFiscalEvidence.totalCentavos, exchangeRate: historyFiscalEvidence.exchangeRate }).from(historyFiscalEvidence).where(inArray(historyFiscalEvidence.clientId, [...clientIds]));
  const modern = await db.select({ clientId: comprobantes.empresaId, issuerCuit: comprobantes.emisorCuit, pointOfSale: comprobantes.ptoVta, documentType: comprobantes.cbteTipo, documentNumber: comprobantes.cbteNro, date: comprobantes.fecha, totalCentavos: comprobantes.importeTotalCentavos, authorizationCode: comprobantes.cae, updatedAt: comprobantes.updatedAt }).from(comprobantes).where(and(inArray(comprobantes.empresaId, [...clientIds]), eq(comprobantes.ambiente, "produccion"), eq(comprobantes.estado, "aprobado"), isNotNull(comprobantes.cae), isNotNull(comprobantes.cbteNro)));
  const legacy = await db.select({ clientId: invoices.clientId, issuerCuit: issuedInvoices.cuit, pointOfSale: issuedInvoices.ptoVta, documentType: issuedInvoices.cbteTipo, documentNumber: issuedInvoices.cbteNro, date: invoices.fechaEmision, currency: invoices.moneda, totalCentavos: issuedInvoices.importeTotalCentavos, exchangeRate: invoices.cotizacion, authorizationCode: issuedInvoices.cae, updatedAt: issuedInvoices.createdAt }).from(issuedInvoices).innerJoin(invoices, eq(issuedInvoices.invoiceId, invoices.id)).where(and(inArray(invoices.clientId, [...clientIds]), eq(invoices.status, "EMITTED"), eq(issuedInvoices.environment, "production"), isNotNull(issuedInvoices.cae)));
  function append(clientId: string, record: FiscalRecord, source: "local" | "imported", updatedAt: Date | null) {
    const snapshot = snapshots.get(clientId);
    if (!snapshot) return;
    try {
      const document = normalize(record);
      snapshot.documents.push(document);
      (source === "local" ? snapshot.localKeys : snapshot.importedKeys).push(document.fiscalKey);
      if (updatedAt && (!snapshot.localUpdatedAt || updatedAt > snapshot.localUpdatedAt)) snapshot.localUpdatedAt = updatedAt;
    } catch {
      snapshot.warning = "INVALID_LOCAL_EVIDENCE";
    }
  }
  for (const row of imported) append(row.clientId, { ...row, authorizationCode: null }, "imported", null);
  for (const row of modern) {
    if (row.issuerCuit.replace(/[- ]/g, "") !== issuers.get(row.clientId) || !row.authorizationCode?.trim() || row.documentNumber === null) continue;
    append(row.clientId, { ...row, documentNumber: row.documentNumber, currency: "PES", exchangeRate: "1" }, "local", row.updatedAt);
  }
  for (const row of legacy) {
    if (row.issuerCuit.replace(/[- ]/g, "") !== issuers.get(row.clientId) || !row.authorizationCode?.trim()) continue;
    append(row.clientId, { ...row, exchangeRate: row.exchangeRate === null ? null : String(row.exchangeRate) }, "local", row.updatedAt);
  }
  return snapshots;
}

function deduplicate(records: NormalizedHistoryDocument[]): NormalizedHistoryDocument[] {
  if (reconcileHistoryDocuments(records, records).some(row => row.status === "conflict")) throw new Error("CONFLICTING_IDENTITY");
  return [...new Map(records.map(record => [record.fiscalKey, record])).values()].sort((a, b) => a.fiscalKey.localeCompare(b.fiscalKey));
}

export async function loadHistoryEvidence(db: HistoryReader, clientId: string): Promise<NormalizedHistoryDocument[]> {
  const snapshot = (await loadSnapshots(db, [clientId])).get(clientId);
  if (!snapshot) throw new Error("CLIENT_NOT_FOUND");
  if (snapshot.warning) throw new Error(snapshot.warning);
  return snapshot.documents;
}

export async function readHistoryEvidence(db: HistoryReader, clientId: string): Promise<NormalizedHistoryDocument[]> {
  return deduplicate(await loadHistoryEvidence(db, clientId));
}

export async function readHistoryEvidenceBatch(db: HistoryReader, clientIds: readonly string[]): Promise<Map<string, HistoryEvidenceSnapshot>> {
  const snapshots = await loadSnapshots(db, clientIds);
  for (const snapshot of snapshots.values()) {
    if (snapshot.warning) { snapshot.documents = []; continue; }
    try {
      snapshot.documents = deduplicate(snapshot.documents);
    } catch {
      snapshot.documents = [];
      snapshot.warning = "CONFLICTING_IDENTITY";
    }
  }
  return snapshots;
}
