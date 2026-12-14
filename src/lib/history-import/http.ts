import { NextResponse } from "next/server";
import { assertSameOrigin, isForbiddenOriginError } from "@/lib/auth/origin";
import { requireAccountantSession, isUnauthorizedError } from "@/lib/auth/session";
import { isUuid } from "@/lib/upload/guard";
import { dashboardDate } from "@/lib/dashboard/aggregate";
import { getDb } from "@/lib/db/client";
import { HistoryImportError } from "./contract";
import { previewHistoryImport, confirmHistoryImport, type HistoryImportInput } from "./service";

const maximumFile = 5 * 1024 * 1024;
const maximumBody = maximumFile + 16384;
class UploadError extends Error {
  constructor(readonly code: string, readonly status = 400) { super(code); }
}
function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
function failure(status: number, code: string) {
  const message = code === "SETUP_REQUIRED" ? "Falta preparar el esquema de historial. El operador debe revisar la migración 0015_history_imports.sql; esta pantalla no la ejecuta." : code === "CONFLICTING_IDENTITY" ? "Hay identidades fiscales en conflicto. No se guardó la importación." : "No se pudo procesar la solicitud de historial. Revisá el archivo, la cobertura y tu sesión.";
  return json({ code, error: message }, status);
}
async function boundedForm(req: Request): Promise<FormData> {
  if (!req.headers.get("content-type")?.startsWith("multipart/form-data;")) throw new UploadError("INVALID_MULTIPART");
  if (Number(req.headers.get("content-length")) > maximumBody) throw new UploadError("FILE_LIMIT", 413);
  const reader = req.body?.getReader();
  if (!reader) throw new UploadError("FILE_REQUIRED");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const chunks: Uint8Array[] = []; let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maximumBody) throw new UploadError("FILE_LIMIT", 413);
          chunks.push(value);
        }
        try { return await new Response(Buffer.concat(chunks), { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData(); }
        catch { throw new UploadError("INVALID_MULTIPART"); }
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new UploadError("UPLOAD_TIMEOUT")); void reader.cancel().catch(() => {}); }, 5000); }),
    ]);
  } finally {
    clearTimeout(timer); void reader.cancel().catch(() => {});
  }
}
async function input(req: Request, clientId: string, confirm: boolean): Promise<HistoryImportInput> {
  const form = await boundedForm(req);
  const allowed = new Set(["file", "from", "to", "coverageDeclared", "expectedFileHash", ...(confirm ? ["confirm"] : [])]);
  for (const key of form.keys()) if (!allowed.has(key) || form.getAll(key).length !== 1) throw new UploadError("INVALID_FIELDS");
  const from = form.get("from"); const to = form.get("to");
  if (typeof from !== "string" || typeof to !== "string" || !dashboardDate(from) || !dashboardDate(to) || from > to || form.get("coverageDeclared") !== "true") throw new UploadError("INVALID_COVERAGE");
  const hash = form.get("expectedFileHash");
  if ((confirm && (form.get("confirm") !== "true" || hash === null)) || (hash !== null && (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)))) throw new UploadError("INVALID_CONFIRMATION");
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new UploadError("FILE_REQUIRED");
  if (file.size > maximumFile) throw new UploadError("FILE_LIMIT", 413);
  if (!['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream', 'application/zip', ''].includes(file.type)) throw new UploadError("UNSUPPORTED_FORMAT");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] !== 80 || bytes[1] !== 75 || bytes[2] !== 3 || bytes[3] !== 4) throw new UploadError("UNSUPPORTED_FORMAT");
  return { clientId, bytes, coverage: { from, to, coverageDeclared: true }, ...(typeof hash === "string" ? { expectedFileHash: hash } : {}) };
}
function missingSchema(error: unknown): boolean {
  let current = error; const seen = new Set<unknown>();
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if ("code" in current && (current.code === "42P01" || current.code === "42703")) return true;
    current = "cause" in current ? current.cause : null;
  }
  return false;
}
export async function historyImportPost(req: Request, context: { params: Promise<{ id: string }> }, mode: "preview" | "confirm"): Promise<Response> {
  try {
    if (!req.headers.get("origin")) return failure(403, "FORBIDDEN_ORIGIN");
    assertSameOrigin(req);
    await requireAccountantSession();
    const { id } = await context.params;
    if (!isUuid(id)) return failure(400, "INVALID_CLIENT_ID");
    const upload = await input(req, id, mode === "confirm");
    const db = getDb();
    if (mode === "preview") {
      const preview = await previewHistoryImport(db, upload);
      return json({ fileHash: preview.fileHash, counts: preview.counts, monthTotals: preview.monthTotals, rows: preview.rows.map(({ document, status }) => ({ status, pointOfSale: document.pointOfSale, documentType: document.documentType, documentNumber: document.documentNumber, date: document.date, currency: document.currency, totalCentavos: document.signedTotalCentavos })) });
    }
    const { receipt, repeated } = await confirmHistoryImport(db, upload);
    return json({ receiptId: receipt.id, repeated, documentCount: receipt.documentCount, newCount: receipt.newCount, matchedCount: receipt.matchedCount });
  } catch (error) {
    if (isForbiddenOriginError(error)) return failure(403, "FORBIDDEN_ORIGIN");
    if (isUnauthorizedError(error)) return failure(401, "UNAUTHORIZED");
    if (error instanceof UploadError) return failure(error.status, error.code);
    if (error instanceof HistoryImportError) return failure(error.code === "FILE_LIMIT" ? 413 : error.code === "CONFLICTING_IDENTITY" ? 409 : 400, error.code);
    if (error instanceof Error && error.message === "FILE_HASH_MISMATCH") return failure(409, "FILE_HASH_MISMATCH");
    if (error instanceof Error && error.message === "CLIENT_NOT_FOUND") return failure(404, "CLIENT_NOT_FOUND");
    if (missingSchema(error)) return failure(503, "SETUP_REQUIRED");
    return failure(503, "UNAVAILABLE");
  }
}
