import { isVerifiedRecipientCondition, type VerifiedRecipientCondition } from "@/domain/review-fiscal-data";
import { readEmissionsEnabled } from "@/adapters/arca/emissions";
import { matchesPilotConfirmation } from "./pilot-rehearsal";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { assertSameOrigin, isForbiddenOriginError } from "@/lib/auth/origin";
import { requireAccountantSession, isUnauthorizedError } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { clients } from "@/lib/db/schema";
import { isUuid } from "@/lib/uuid";
import { resolveArcaEnvironment } from "@/lib/emission/environment";
import { IssuerIdentityError, requireRepresentedIssuer } from "@/lib/emission/production-issuer";
import { getCredentialInfo } from "@/lib/credentials/service";
import { confirmInvoiceImport, previewInvoiceImport, InvoiceImportError } from "./service";
import { generateInvoiceTemplate } from "./template";
import { MAX_OVERRIDE_BYTES, MAX_SELECTION_BYTES } from "./contract";
import { InvoiceSelectionError } from "./selection";
import { InvoiceOverrideError } from "./overrides";
import { InvoiceStateError } from "@/lib/review/workflow";

export const importJson = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
export function importFailure(error: unknown): Response {
  if (error instanceof IssuerIdentityError) return importJson({ error: error.message }, 409);
  if (isForbiddenOriginError(error)) return importJson({ error: "Solicitud de otro origen rechazada." }, 403);
  if (isUnauthorizedError(error)) return importJson({ error: "Se requiere autenticación." }, 401);
  if (error instanceof InvoiceImportError) return importJson({ error: error.message, ...(error.errors ? { errors: error.errors } : {}) }, error.status);
  if (error instanceof InvoiceSelectionError) return importJson({ error: error.message }, 400);
  if (error instanceof InvoiceOverrideError) return importJson({ error: error.message }, 400);
  if (error instanceof InvoiceStateError) return importJson({ error: error.publicMessage ?? "No se pudo aprobar el lote. Revise los datos fiscales y vuelva a generar la vista previa. No se importó ninguna fila." }, 422);
  if (isInvoiceImportSetupRequired(error)) return importJson({ code: "SETUP_REQUIRED", error: "Falta preparar el esquema Excel. El operador debe revisar la migración 0017_excel_invoice_sources.sql; esta pantalla no la ejecuta." }, 503);
  return importJson({ error: "No se pudo procesar el archivo. Revise la configuración y vuelva a intentar." }, 503);
}
export function isInvoiceImportSetupRequired(error: unknown): boolean {
  let cause = error;
  const seen = new Set<unknown>();
  while (cause && typeof cause === "object" && !seen.has(cause)) {
    seen.add(cause);
    if ("code" in cause && ["42P01", "42703"].includes(String(cause.code))) return true;
    cause = "cause" in cause ? cause.cause : undefined;
  }
  return false;
}
const maxConditionsBytes = 40 * 1024;
async function readForm(req: Request) {
  const maximum = maxConditionsBytes + 5 * 1024 * 1024 + MAX_OVERRIDE_BYTES + MAX_SELECTION_BYTES + 16384;
  const contentType = req.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data;")) throw new InvoiceImportError(400, "Seleccione un archivo XLSX.");
  if (Number(req.headers.get("content-length")) > maximum) throw new InvoiceImportError(413, "El archivo supera 5 MiB.");
  const reader = req.body?.getReader();
  if (!reader) throw new InvoiceImportError(400, "Seleccione un archivo XLSX.");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const chunks: Uint8Array[] = [];
        let size = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maximum) throw new InvoiceImportError(413, "El archivo supera 5 MiB.");
          chunks.push(value);
        }
        try { return await new Response(Buffer.concat(chunks), { headers: { "content-type": contentType } }).formData(); }
        catch { throw new InvoiceImportError(400, "El cuerpo multipart no es válido."); }
      })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new InvoiceImportError(408, "La carga tardó demasiado. Intente nuevamente.")); void reader.cancel().catch(() => {}); }, 5000); }),
    ]);
  } finally { clearTimeout(timer); void reader.cancel().catch(() => {}); }
}
function streamPreview(req: Request, db: ReturnType<typeof getDb>, input: Parameters<typeof previewInvoiceImport>[1]) {
  const scope = req.headers.get("X-Preview-Id");
  if (!scope || !isUuid(scope)) throw new InvoiceImportError(400, "Vista previa inválida.");
  const controller = new AbortController();
  const signal = AbortSignal.any([req.signal, controller.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(output) {
      function send(value: unknown) {
        if (!signal.aborted) output.enqueue(encoder.encode(JSON.stringify(value) + "\n"));
      }
      try {
        const preview = await previewInvoiceImport(db, input, {
          scope, signal, progress: (done, total) => send({ done, total }),
        });
        send({ preview });
      } catch (error) {
        send(await importFailure(error).json());
      } finally {
        if (!signal.aborted) output.close();
      }
    },
    cancel() { controller.abort(); },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "private, no-store, no-transform" } });
}

export async function invoiceImportHttp(req: Request, mode: "template" | "preview" | "confirm") {
  try {
    if (mode !== "template" && !req.headers.get("origin")) return importJson({ error: "Se requiere un origen válido." }, 403);
    assertSameOrigin(req);
    await requireAccountantSession();
    const clientId = new URL(req.url).searchParams.get("clientId") ?? "";
    if (!isUuid(clientId)) throw new InvoiceImportError(400, "Seleccione una empresa emisora válida.");
    const db = getDb();
    if (mode === "template") {
      const [client] = await db.select().from(clients).where(eq(clients.id, clientId));
      if (!client) throw new InvoiceImportError(404, "Empresa inexistente.");
      return new Response(Buffer.from(generateInvoiceTemplate()), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": "attachment; filename=plantilla-facturas.xlsx", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    const form = await readForm(req);
    const rehearsal = mode === "preview" && form.has("pilotCheck");
    const allowed = rehearsal ? ["file", "overrides", "selection", "pilotCheck"]
      : ["file", "binding", "confirmed", "overrides", "selection", "expectedConditions"];
    for (const key of form.keys()) if (!allowed.includes(key) || form.getAll(key).length !== 1) throw new InvoiceImportError(400, "Campos de importación inválidos.");
    const file = form.get("file");
    if (!(file instanceof File) || !file.size || !file.name.toLowerCase().endsWith(".xlsx")) throw new InvoiceImportError(400, "Seleccione un archivo XLSX.");
    if (file.size > 5 * 1024 * 1024) throw new InvoiceImportError(413, "El archivo supera 5 MiB.");
    const corrections = form.get("overrides");
    let overrides: unknown;
    if (corrections !== null) {
      if (typeof corrections !== "string" || Buffer.byteLength(corrections) > MAX_OVERRIDE_BYTES) throw new InvoiceOverrideError();
      try { overrides = JSON.parse(corrections); } catch { throw new InvoiceOverrideError(); }
    }
    const selected = form.get("selection");
    let selection: unknown;
    if (selected !== null) {
      if (typeof selected !== "string" || Buffer.byteLength(selected) > MAX_SELECTION_BYTES) throw new InvoiceSelectionError();
      try { selection = JSON.parse(selected); } catch { throw new InvoiceSelectionError(); }
    }
    const input = { clientId, bytes: new Uint8Array(await file.arrayBuffer()), fileName: file.name, environment: resolveArcaEnvironment(process.env), overrides, selection };
    if (input.environment === "production") {
      const certificate = await getCredentialInfo(db);
      await requireRepresentedIssuer(db, certificate?.cuit ?? null, { clientId });
    }
    if (rehearsal) {
      if (readEmissionsEnabled() || input.environment !== "production")
        return importJson({ error: "El ensayo requiere Producción con la facturación desactivada." }, 409);
      const raw = form.get("pilotCheck");
      let check: unknown;
      if (typeof raw !== "string" || raw.length > 1024) return importJson({ error: "Confirmación inválida." }, 400);
      try { check = JSON.parse(raw); } catch { return importJson({ error: "Confirmación inválida." }, 400); }
      // Rebuild from the file and fresh evidence, never from the preview cache.
      const current = await previewInvoiceImport(db, input);
      if (!matchesPilotConfirmation(current.pilot, check))
        return importJson({ error: "La confirmación no coincide o el lote cambió. Volvé a validar la vista previa." }, 409);
      return importJson({ simulationOnly: true, verified: true });
    }
    if (mode === "preview" && req.headers.get("accept") === "application/x-ndjson") return streamPreview(req, db, input);
    if (mode === "preview") return importJson(await previewInvoiceImport(db, input));
    const binding = form.get("binding");
    if (form.get("confirmed") !== "true" || typeof binding !== "string" || !/^[a-f0-9]{64}$/.test(binding)) throw new InvoiceImportError(400, "Confirme explícitamente la vista previa vigente.");
    const raw = form.get("expectedConditions");
    let expectedConditions: Record<string, VerifiedRecipientCondition> = {};
    if (raw !== null) {
      const invalid = new InvoiceImportError(400, "Condiciones de IVA inválidas. Genere una nueva vista previa.");
      if (typeof raw !== "string" || Buffer.byteLength(raw) > maxConditionsBytes) throw invalid;
      try { expectedConditions = JSON.parse(raw); } catch { throw invalid; }
      if (!expectedConditions || typeof expectedConditions !== "object" || Array.isArray(expectedConditions) ||
          Object.entries(expectedConditions).some(([cuit, condition]) => !/^\d{11}$/.test(cuit) || !isVerifiedRecipientCondition(condition))) throw invalid;
    }
    const result = await confirmInvoiceImport(db, { ...input, binding, expectedConditions }, { gateway: async () => {
      const { buildArcaGateway } = await import("@/lib/emission/gateway");
      return buildArcaGateway(db);
    } });
    const readyHref = `/review?batch=${encodeURIComponent(result.receipt.batchId)}&status=${result.pilotInvoiceId ? "reviewed" : "ready"}`;
    const reviewHref = result.hasReviewed ? `/review?batch=${encodeURIComponent(result.receipt.batchId)}&status=reviewed` : readyHref;
    return importJson({ ...result, readyHref, reviewHref, batchHref: `/batches` });
  } catch (error) { return importFailure(error); }
}
