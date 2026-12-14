import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/auth/session", async original => ({ ...await original<typeof import("@/lib/auth/session")>(), requireAccountantSession: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: vi.fn(() => ({})) }));
vi.mock("@/lib/history-import/service", () => ({ previewHistoryImport: vi.fn(), confirmHistoryImport: vi.fn() }));
import { requireAccountantSession, UnauthorizedError } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { previewHistoryImport, confirmHistoryImport } from "./service";
import { HistoryImportError } from "./contract";
import { POST as preview } from "@/app/api/clients/[id]/history-import/preview/route";
import { POST as confirm } from "@/app/api/clients/[id]/history-import/confirm/route";
const id = "11111111-1111-4111-8111-111111111111";
const context = { params: Promise.resolve({ id }) };
const hash = "a".repeat(64);
function request(fields: Record<string, string> = {}, file = true, origin = "https://app.example.com") {
  const data = new FormData();
  data.set("from", "2026-01-01"); data.set("to", "2026-01-31"); data.set("coverageDeclared", "true");
  if (file) data.set("file", new File([new Uint8Array([80, 75, 3, 4])], "history.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return new Request("https://app.example.com/api/import", { method: "POST", headers: { host: "app.example.com", origin }, body: data });
}
beforeEach(() => { vi.clearAllMocks(); vi.mocked(requireAccountantSession).mockResolvedValue(); });
afterEach(() => { vi.useRealTimers(); });
it("both routes reject origin/auth before database or file reads", async () => {
  for (const handler of [preview, confirm]) {
    const req = request({}, true, "https://evil.example.com"); const read = vi.spyOn(req, "formData");
    expect((await handler(req, context)).status).toBe(403); expect(read).not.toHaveBeenCalled();
    expect((await handler(request({}, true, ""), context)).status).toBe(403);
  }
  vi.mocked(requireAccountantSession).mockRejectedValue(new UnauthorizedError());
  for (const handler of [preview, confirm]) expect((await handler(request(), context)).status).toBe(401);
  expect(getDb).not.toHaveBeenCalled(); expect(previewHistoryImport).not.toHaveBeenCalled(); expect(confirmHistoryImport).not.toHaveBeenCalled();
});
it("validates UUID, allowlisted fields, dates, declaration, original file and confirmation hash before DB", async () => {
  expect((await preview(request(), { params: Promise.resolve({ id: "bad" }) })).status).toBe(400);
  const invalidPreviewFields: Record<string, string>[] = [{ from: "2026-02-30" }, { to: "2025-01-01" }, { coverageDeclared: "false" }, { documents: "[]" }, { environment: "test" }];
  for (const fields of invalidPreviewFields) expect((await preview(request(fields), context)).status).toBe(400);
  expect((await preview(request({}, false), context)).status).toBe(400);
  const invalidConfirmFields: Record<string, string>[] = [{}, { confirm: "true" }, { confirm: "true", expectedFileHash: "bad" }];
  for (const fields of invalidConfirmFields) expect((await confirm(request(fields), context)).status).toBe(400);
  expect((await confirm(request({ confirm: "true", expectedFileHash: hash }, false), context)).status).toBe(400);
  expect(getDb).not.toHaveBeenCalled(); expect(confirmHistoryImport).not.toHaveBeenCalled();
});
it("bounds actual upload bytes independent of headers", async () => {
  const req = request();
  const data = new FormData(); data.set("file", new File([new Uint8Array(5 * 1024 * 1024 + 1)], "large.xlsx"));
  data.set("from", "2026-01-01"); data.set("to", "2026-01-31"); data.set("coverageDeclared", "true");
  const large = new Request(req.url, { method: "POST", headers: { host: "app.example.com", origin: "https://app.example.com" }, body: data });
  expect((await preview(large, context)).status).toBe(413); expect(getDb).not.toHaveBeenCalled();
});
it("bounds elapsed upload time and cancels unfinished multipart before DB", async () => {
  vi.useFakeTimers(); const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode("--pending\\r\\n")); }, cancel });
  const init: RequestInit & { duplex: string } = { method: "POST", headers: { host: "app.example.com", origin: "https://app.example.com", "content-type": "multipart/form-data; boundary=pending" }, body, duplex: "half" };
  const pending = preview(new Request("https://app.example.com", init), context);
  await vi.advanceTimersByTimeAsync(5100);
  const response = await pending; expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ code: "UPLOAD_TIMEOUT" }); expect(cancel).toHaveBeenCalled(); expect(getDb).not.toHaveBeenCalled();
});
it("malformed multipart and non-ZIP input do not access database", async () => {
  const headers = { host: "app.example.com", origin: "https://app.example.com", "content-type": "multipart/form-data; boundary=invalid" };
  expect((await preview(new Request("https://app.example.com", { method: "POST", headers, body: "bad" }), context)).status).toBe(400);
  const data = new FormData(); data.set("file", new File(["not zip"], "book.xlsx")); data.set("from", "2026-01-01"); data.set("to", "2026-01-31"); data.set("coverageDeclared", "true");
  expect((await preview(new Request("https://app.example.com", { method: "POST", headers: { host: "app.example.com", origin: "https://app.example.com" }, body: data }), context)).status).toBe(400); expect(getDb).not.toHaveBeenCalled();
});
it("preview uses original bytes, returns only safe row identity and never saves", async () => {
  vi.mocked(previewHistoryImport).mockResolvedValue({ fileHash: hash, issuerCuit: "20123456786", coverage: { from: "2026-01-01", to: "2026-01-31", coverageDeclared: true }, documents: [], monthTotals: [], rows: [{ status: "new", document: { fiscalKey: "synthetic", environment: "produccion", issuerCuit: "20123456786", pointOfSale: 1, documentType: 11, documentNumber: 1, date: "2026-01-01", currency: "PES", totalCentavos: 100, signedTotalCentavos: 100, exchangeRate: "1", authorizationCode: "123456789" } }], counts: { new: 8, matched: 1, conflict: 0 } });
  const response = await preview(request(), context);
  expect(response.status).toBe(200); expect(await response.json()).toEqual({ fileHash: hash, monthTotals: [], rows: [{ status: "new", pointOfSale: 1, documentType: 11, documentNumber: 1, date: "2026-01-01", currency: "PES", totalCentavos: 100 }], counts: { new: 8, matched: 1, conflict: 0 } });
  expect(response.headers.get("cache-control")).toBe("no-store"); expect(previewHistoryImport).toHaveBeenCalledWith({}, expect.objectContaining({ clientId: id, bytes: new Uint8Array([80, 75, 3, 4]) })); expect(confirmHistoryImport).not.toHaveBeenCalled();
});
it("confirm reparses via transaction service and returns idempotent receipt counters only", async () => {
  vi.mocked(confirmHistoryImport).mockResolvedValue({ repeated: true, receipt: { id, clientId: id, issuerCuit: "20123456786", fileHash: hash, from: "2026-01-01", to: "2026-01-31", coverageDeclared: true, documentCount: 9, newCount: 8, matchedCount: 1, createdAt: new Date("2026-02-01") } });
  const response = await confirm(request({ confirm: "true", expectedFileHash: hash }), context);
  expect(response.status).toBe(200); expect(await response.json()).toEqual({ receiptId: id, repeated: true, documentCount: 9, newCount: 8, matchedCount: 1 });
  expect(confirmHistoryImport).toHaveBeenCalledWith({}, expect.objectContaining({ expectedFileHash: hash, bytes: new Uint8Array([80, 75, 3, 4]) })); expect(previewHistoryImport).not.toHaveBeenCalled();
});
it("maps parser/conflict/hash/missing migration errors without exception data", async () => {
  const cases = [ { error: new HistoryImportError("ISSUER_MISMATCH"), status: 400, code: "ISSUER_MISMATCH" }, { error: new HistoryImportError("FILE_LIMIT"), status: 413, code: "FILE_LIMIT" }, { error: new HistoryImportError("CONFLICTING_IDENTITY"), status: 409, code: "CONFLICTING_IDENTITY" }, { error: new Error("FILE_HASH_MISMATCH"), status: 409, code: "FILE_HASH_MISMATCH" }, { error: { cause: { code: "42P01", message: "secret SQL" } }, status: 503, code: "SETUP_REQUIRED" }, { error: new Error("secret SQL PII"), status: 503, code: "UNAVAILABLE" }, { error: new TypeError("secret SQL PII"), status: 503, code: "UNAVAILABLE" } ];
  for (const item of cases) {
    vi.mocked(confirmHistoryImport).mockRejectedValueOnce(item.error);
    const response = await confirm(request({ confirm: "true", expectedFileHash: hash }), context);
    expect(response.status).toBe(item.status); const body = await response.json(); const message = item.code === "SETUP_REQUIRED" ? "Falta preparar el esquema de historial. El operador debe revisar la migración 0015_history_imports.sql; esta pantalla no la ejecuta." : item.code === "CONFLICTING_IDENTITY" ? "Hay identidades fiscales en conflicto. No se guardó la importación." : "No se pudo procesar la solicitud de historial. Revisá el archivo, la cobertura y tu sesión.";
    expect(body).toEqual({ code: item.code, error: message }); expect(JSON.stringify(body)).not.toMatch(/Martin|secret|SQL|PII/);
  }
});
