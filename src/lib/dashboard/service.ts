import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/types";
import { clients, historyImportReceipts } from "@/lib/db/schema";
import { readHistoryEvidenceBatch, type HistoryEvidenceSnapshot, type HistoryReader } from "@/lib/history-import/evidence";
import { aggregateDashboard, dashboardDate, type DashboardMetrics } from "./aggregate";

export type DashboardWarning = "CONFLICTING_IDENTITY" | "INVALID_LOCAL_EVIDENCE" | "TOTAL_OVERFLOW" | "ISSUER_CHANGED";
export interface DashboardClient {
  id: string;
  cuit: string;
  razonSocial: string;
  condicionIva: typeof clients.$inferSelect.condicionIva;
  ptoVta?: number;
}
export interface DashboardImport {
  id: string;
  issuerCuit: string;
  from: string;
  to: string;
  coverageDeclared: boolean;
  documentCount: number;
  newCount: number;
  matchedCount: number;
  createdAt: string;
}
export interface ClientDashboard {
  status: "ready";
  client: DashboardClient;
  asOf: string;
  metrics: DashboardMetrics | null;
  warnings: DashboardWarning[];
  sources: {
    localDocuments: number;
    importedDocuments: number;
    bothDocuments: number;
    localUpdatedAt: string | null;
    lastImportedAt: string | null;
  } | null;
  imports: DashboardImport[];
  threshold: { status: "unavailable"; reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" };
}
export type DashboardFailure = { status: "setup-required" } | { status: "unavailable" } | { status: "invalid-as-of" };
export type ClientDashboardResult = ClientDashboard | DashboardFailure | { status: "client-not-found" };
export type PortfolioDashboardResult = { status: "ready"; asOf: string; clients: ClientDashboard[] } | DashboardFailure;

function databaseFailure(error: unknown): DashboardFailure {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    if ("code" in current && (current.code === "42P01" || current.code === "42703")) return { status: "setup-required" };
    current = "cause" in current ? current.cause : null;
  }
  return { status: "unavailable" };
}
async function loadImports(db: HistoryReader, ids: string[]): Promise<Map<string, DashboardImport[]>> {
  const result = new Map<string, DashboardImport[]>();
  if (!ids.length) return result;
  const receipts = await db.select({ clientId: historyImportReceipts.clientId, id: historyImportReceipts.id, issuerCuit: historyImportReceipts.issuerCuit, from: historyImportReceipts.from, to: historyImportReceipts.to, coverageDeclared: historyImportReceipts.coverageDeclared, documentCount: historyImportReceipts.documentCount, newCount: historyImportReceipts.newCount, matchedCount: historyImportReceipts.matchedCount, createdAt: historyImportReceipts.createdAt }).from(historyImportReceipts).where(inArray(historyImportReceipts.clientId, ids));
  for (const receipt of receipts) {
    const list = result.get(receipt.clientId) ?? [];
    list.push({ id: receipt.id, issuerCuit: receipt.issuerCuit, from: receipt.from, to: receipt.to, coverageDeclared: receipt.coverageDeclared, documentCount: receipt.documentCount, newCount: receipt.newCount, matchedCount: receipt.matchedCount, createdAt: receipt.createdAt.toISOString() });
    result.set(receipt.clientId, list);
  }
  for (const list of result.values()) list.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  return result;
}
function buildDashboard(client: DashboardClient, snapshot: HistoryEvidenceSnapshot, imports: DashboardImport[], asOf: string): ClientDashboard {
  const warnings: DashboardWarning[] = snapshot.warning ? [snapshot.warning] : [];
  const issuer = client.cuit.replace(/[- ]/g, "");
  if (snapshot.documents.some(document => document.issuerCuit !== issuer) || imports.some(receipt => receipt.issuerCuit !== issuer)) warnings.push("ISSUER_CHANGED");
  let metrics: DashboardMetrics | null = null;
  let sources: ClientDashboard["sources"] = null;
  if (!warnings.length) {
    try {
      metrics = aggregateDashboard(snapshot.documents, imports.filter(receipt => receipt.coverageDeclared && receipt.issuerCuit === issuer), asOf);
      const eligible = new Set(snapshot.documents.filter(document => document.date <= asOf).map(document => document.fiscalKey));
      const local = new Set(snapshot.localKeys.filter(key => eligible.has(key)));
      const imported = new Set(snapshot.importedKeys.filter(key => eligible.has(key)));
      sources = { localDocuments: local.size, importedDocuments: imported.size, bothDocuments: [...local].filter(key => imported.has(key)).length, localUpdatedAt: snapshot.localUpdatedAt?.toISOString() ?? null, lastImportedAt: imports[0]?.createdAt ?? null };
    } catch {
      warnings.push("TOTAL_OVERFLOW");
    }
  }
  return { status: "ready", client, asOf, metrics, warnings, sources, imports, threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" } };
}
const clientSelection = { id: clients.id, cuit: clients.cuit, razonSocial: clients.razonSocial, condicionIva: clients.condicionIva };

export async function getClientDashboard(db: Db, clientId: string, asOf?: string | Date): Promise<ClientDashboardResult> {
  const date = dashboardDate(asOf);
  if (!date) return { status: "invalid-as-of" };
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId)) return { status: "client-not-found" };
  try {
    return await db.transaction<ClientDashboardResult>(async tx => {
      const [client] = await tx.select({ ...clientSelection, ptoVta: clients.ptoVta }).from(clients).where(eq(clients.id, clientId));
      if (!client) return { status: "client-not-found" };
      const snapshots = await readHistoryEvidenceBatch(tx, [clientId]);
      const imports = await loadImports(tx, [clientId]);
      const snapshot = snapshots.get(clientId);
      if (!snapshot) return { status: "client-not-found" };
      return buildDashboard(client, snapshot, imports.get(clientId) ?? [], date);
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  } catch (error) {
    return databaseFailure(error);
  }
}

export async function getPortfolioDashboard(db: Db, asOf?: string | Date): Promise<PortfolioDashboardResult> {
  const date = dashboardDate(asOf);
  if (!date) return { status: "invalid-as-of" };
  try {
    return await db.transaction<PortfolioDashboardResult>(async tx => {
      const owners = await tx.select(clientSelection).from(clients).orderBy(clients.razonSocial, clients.id);
      const dashboards: ClientDashboard[] = [];
      for (let offset = 0; offset < owners.length; offset += 200) {
        const chunk = owners.slice(offset, offset + 200);
        const ids = chunk.map(client => client.id);
        const snapshots = await readHistoryEvidenceBatch(tx, ids);
        const imports = await loadImports(tx, ids);
        for (const client of chunk) {
          const snapshot = snapshots.get(client.id);
          if (!snapshot) return { status: "unavailable" };
          dashboards.push(buildDashboard(client, snapshot, imports.get(client.id) ?? [], date));
        }
      }
      return { status: "ready", asOf: date, clients: dashboards };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  } catch (error) {
    return databaseFailure(error);
  }
}
