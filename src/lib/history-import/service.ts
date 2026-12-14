import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/types";
import { clients, historyFiscalEvidence, historyImportObservations, historyImportReceipts } from "@/lib/db/schema";
import type { DeclaredCoverage, HistoryPreviewRow, ParsedHistoryFile } from "./contract";
import { HistoryImportError } from "./contract";
import { parseHistoryWorkbook, reconcileHistoryDocuments } from "./parser";
import { loadHistoryEvidence, type HistoryReader } from "./evidence";

export interface HistoryImportInput {
  clientId: string;
  bytes: Uint8Array;
  coverage: DeclaredCoverage;
  expectedFileHash?: string;
}
export interface HistoryImportPreview extends ParsedHistoryFile {
  rows: HistoryPreviewRow[];
  counts: { new: number; matched: number; conflict: number };
}
export type HistoryImportReceipt = typeof historyImportReceipts.$inferSelect;
export interface HistoryConfirmation {
  receipt: HistoryImportReceipt;
  repeated: boolean;
}

async function parseForClient(db: HistoryReader, input: HistoryImportInput): Promise<ParsedHistoryFile> {
  const [client] = await db.select().from(clients).where(eq(clients.id, input.clientId));
  if (!client) throw new Error("CLIENT_NOT_FOUND");
  const parsed = parseHistoryWorkbook({ bytes: input.bytes, coverage: input.coverage, clientCuit: client.cuit });
  if (input.expectedFileHash !== undefined && input.expectedFileHash !== parsed.fileHash) throw new Error("FILE_HASH_MISMATCH");
  return parsed;
}
async function reconcile(db: HistoryReader, clientId: string, parsed: ParsedHistoryFile): Promise<HistoryImportPreview> {
  const rows = reconcileHistoryDocuments(parsed.documents, await loadHistoryEvidence(db, clientId));
  const counts = { new: 0, matched: 0, conflict: 0 };
  for (const row of rows) counts[row.status]++;
  return { ...parsed, rows, counts };
}
export async function previewHistoryImport(db: Db, input: HistoryImportInput): Promise<HistoryImportPreview> {
  return reconcile(db, input.clientId, await parseForClient(db, input));
}
export async function listHistoryImports(db: HistoryReader, clientId: string): Promise<HistoryImportReceipt[]> {
  return db.select().from(historyImportReceipts).where(eq(historyImportReceipts.clientId, clientId)).orderBy(desc(historyImportReceipts.createdAt), historyImportReceipts.id);
}
export async function listHistoryImportObservations(db: HistoryReader, clientId: string, receiptId: string) {
  return db.select({ evidence: historyFiscalEvidence, authorizationCode: historyImportObservations.authorizationCode })
    .from(historyImportObservations)
    .innerJoin(historyImportReceipts, eq(historyImportReceipts.id, historyImportObservations.receiptId))
    .innerJoin(historyFiscalEvidence, eq(historyFiscalEvidence.id, historyImportObservations.evidenceId))
    .where(and(eq(historyImportReceipts.clientId, clientId), eq(historyImportReceipts.id, receiptId)))
    .orderBy(historyFiscalEvidence.id);
}
export async function confirmHistoryImport(db: Db, input: HistoryImportInput): Promise<HistoryConfirmation> {
  return db.transaction(async tx => {
    const [client] = await tx.select().from(clients).where(eq(clients.id, input.clientId)).for("update");
    if (!client) throw new Error("CLIENT_NOT_FOUND");
    const parsed = await parseForClient(tx, input);
    const [previous] = await tx.select().from(historyImportReceipts).where(and(
      eq(historyImportReceipts.clientId, input.clientId),
      eq(historyImportReceipts.issuerCuit, parsed.issuerCuit),
      eq(historyImportReceipts.fileHash, parsed.fileHash),
      eq(historyImportReceipts.from, parsed.coverage.from),
      eq(historyImportReceipts.to, parsed.coverage.to),
      eq(historyImportReceipts.coverageDeclared, parsed.coverage.coverageDeclared),
    ));
    if (previous) return { receipt: previous, repeated: true };
    const preview = await reconcile(tx, input.clientId, parsed);
    if (preview.counts.conflict > 0) throw new HistoryImportError("CONFLICTING_IDENTITY");
    const [receipt] = await tx.insert(historyImportReceipts).values({
      clientId: input.clientId, issuerCuit: parsed.issuerCuit, fileHash: parsed.fileHash,
      from: parsed.coverage.from, to: parsed.coverage.to, coverageDeclared: parsed.coverage.coverageDeclared,
      documentCount: parsed.documents.length, newCount: preview.counts.new, matchedCount: preview.counts.matched,
    }).returning();
    if (!receipt) throw new Error("HISTORY_RECEIPT_NOT_CREATED");
    for (const document of parsed.documents) {
      const [inserted] = await tx.insert(historyFiscalEvidence).values({
        clientId: input.clientId, issuerCuit: document.issuerCuit, environment: document.environment,
        pointOfSale: document.pointOfSale, documentType: document.documentType, documentNumber: document.documentNumber,
        date: document.date, currency: document.currency, totalCentavos: document.totalCentavos, exchangeRate: document.exchangeRate,
      }).onConflictDoNothing().returning();
      const [existing] = inserted ? [inserted] : await tx.select().from(historyFiscalEvidence).where(and(
        eq(historyFiscalEvidence.environment, document.environment), eq(historyFiscalEvidence.issuerCuit, document.issuerCuit),
        eq(historyFiscalEvidence.pointOfSale, document.pointOfSale), eq(historyFiscalEvidence.documentType, document.documentType),
        eq(historyFiscalEvidence.documentNumber, document.documentNumber),
      ));
      if (!existing || existing.clientId !== input.clientId || existing.date !== document.date || existing.currency !== document.currency || existing.totalCentavos !== document.totalCentavos || existing.exchangeRate !== document.exchangeRate) throw new HistoryImportError("CONFLICTING_IDENTITY");
      await tx.insert(historyImportObservations).values({ receiptId: receipt.id, evidenceId: existing.id, authorizationCode: document.authorizationCode });
    }
    return { receipt, repeated: false };
  }, { isolationLevel: "read committed" });
}
