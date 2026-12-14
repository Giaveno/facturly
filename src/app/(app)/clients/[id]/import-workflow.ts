import type { HistoryMonthTotal } from "@/lib/history-import/contract";
export interface ImportPreview {
  fileHash: string;
  counts: { new: number; matched: number; conflict: number };
  monthTotals: HistoryMonthTotal[];
  rows: { status: "new" | "matched" | "conflict"; pointOfSale: number; documentType: number; documentNumber: number; date: string; currency: string; totalCentavos: number }[];
}
export interface ImportState { preview: ImportPreview | null; busy: "preview" | "confirm" | null; message: string | null }
type ImportEvent = { type: "change"; field: string } | { type: "start"; phase: "preview" | "confirm" } | { type: "preview"; preview: ImportPreview } | { type: "error" | "confirmed"; message: string };
export const initialImportState: ImportState = { preview: null, busy: null, message: null };
export function importTransition(state: ImportState, event: ImportEvent): ImportState {
  if (event.type === "change") return initialImportState;
  if (event.type === "start") return { preview: event.phase === "confirm" ? state.preview : null, busy: event.phase, message: null };
  if (event.type === "preview") return { preview: event.preview, busy: null, message: null };
  return { preview: null, busy: null, message: event.message };
}
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
export function isImportPreview(value: unknown): value is ImportPreview {
  if (!record(value) || typeof value.fileHash !== "string" || !/^[a-f0-9]{64}$/.test(value.fileHash) || !record(value.counts) || !Array.isArray(value.rows) || !Array.isArray(value.monthTotals)) return false;
  const count = (number: unknown) => typeof number === "number" && Number.isSafeInteger(number) && number >= 0;
  return count(value.counts.new) && count(value.counts.matched) && count(value.counts.conflict) && value.rows.every((row: unknown) => record(row) && ["new", "matched", "conflict"].includes(String(row.status)) && count(row.pointOfSale) && count(row.documentType) && count(row.documentNumber) && typeof row.date === "string" && typeof row.currency === "string" && typeof row.totalCentavos === "number" && Number.isSafeInteger(row.totalCentavos)) && value.monthTotals.every((month: unknown) => record(month) && typeof month.month === "string" && (month.currency === "PES" || month.currency === "DOL") && count(month.documentCount) && typeof month.totalCentavos === "number" && Number.isSafeInteger(month.totalCentavos));
}
export function responseError(value: unknown): string {
  if (record(value) && typeof value.code === "string" && /^[A-Z_]{1,64}$/.test(value.code)) return `No se pudo completar la operación (${value.code}). Revisá los datos y volvé a previsualizar.`;
  return "No se pudo completar la operación. Revisá tu sesión y volvé a intentar.";
}
export function isConfirmation(value: unknown): value is { receiptId: string; repeated: boolean; documentCount: number; newCount: number; matchedCount: number } {
  return record(value) && typeof value.receiptId === "string" && /^[a-f0-9-]{36}$/i.test(value.receiptId) && typeof value.repeated === "boolean" && [value.documentCount, value.newCount, value.matchedCount].every(count => typeof count === "number" && Number.isSafeInteger(count) && count >= 0);
}
