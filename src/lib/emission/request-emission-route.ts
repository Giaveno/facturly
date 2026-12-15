import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { inArray } from "drizzle-orm";
import { listInvoiceOrigins } from "@/lib/invoices/read-model";
import { getDb } from "@/lib/db/client";
import { emissionRequestItems } from "@/lib/db/schema";
import { assertSameOrigin, isForbiddenOriginError } from "@/lib/auth/origin";
import { requireAccountantSession, isUnauthorizedError } from "@/lib/auth/session";
import { isUuid } from "@/lib/uuid";
import { inngest } from "@/lib/inngest/client";
import { batchEmissionRows, summarizeBatch } from "./batch-summary";
import { readEmissionsEnabled, assertEmissionConfiguration, EmissionConfigurationError } from "@/adapters/arca/emissions";
import { selectedBatchBinding } from "./batch-pilot-config";
import { BatchError } from "@/lib/batches/batches";
import { assertConfirmedEmissionEnvironment, createEmissionRequest, dispatchEmissionRequest, EmissionRequestError, getEmissionRequest } from "./request-emission";
import { isExplicitArcaEnvironment } from "./presentation-environment";

export async function handleEmissionRequest(req: Request, id: string, kind: "invoice" | "batch") {
  const correlationId = randomUUID();
  const failure = (status: number, error: string, requestId?: string) => NextResponse.json({ error, correlationId, ...(requestId ? { requestId } : {}) }, { status });
  if (!isUuid(id)) return failure(400, "Identificador inválido.");
  try { assertSameOrigin(req); }
  catch (error) {
    if (isForbiddenOriginError(error)) return failure(403, "Cross-origin request rejected");
    throw error;
  }
  try { await requireAccountantSession(); }
  catch (error) {
    if (isUnauthorizedError(error)) return failure(401, "Authentication required");
    throw error;
  }
  try {
    if (req.method === "GET") {
      const db = getDb();
      const detailed = new URL(req.url).searchParams.get("summary") === "1";
      const rows = detailed && kind === "batch" ? await batchEmissionRows(db, id) : null;
      const ids = rows ? rows.flatMap(row => row.invoiceId ? [row.invoiceId] : [])
        : (await listInvoiceOrigins(db)).filter(origin => kind === "invoice" ? origin.invoiceId === id : origin.batchId === id).map(origin => origin.invoiceId);
      const owners = ids.length ? await db.select({ requestId: emissionRequestItems.requestId }).from(emissionRequestItems).where(inArray(emissionRequestItems.invoiceId, ids)) : [];
      const requests = await Promise.all([...new Set(owners.map(owner => owner.requestId))].map(requestId => getEmissionRequest(db, requestId)));
      return NextResponse.json({
        requests: requests.filter(request => request !== null),
        ...(detailed && { enabled: readEmissionsEnabled(), summary: rows ? summarizeBatch(rows) : null }),
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    let body: unknown;
    try { body = await req.json(); } catch { return failure(400, "Se requiere confirmar la emisión y un identificador de solicitud."); }
    if (!body || typeof body !== "object" || !("confirmed" in body) || body.confirmed !== true || !("requestId" in body) || typeof body.requestId !== "string" || !isUuid(body.requestId) || ("retry" in body && typeof body.retry !== "boolean")) {
      return failure(400, "Se requiere confirmar la emisión y un identificador de solicitud.");
    }
    const retry = "retry" in body && body.retry === true;
    const expectedAttempt = "attempt" in body && typeof body.attempt === "string" ? body.attempt : undefined;
    if (retry && (!expectedAttempt || !isUuid(expectedAttempt))) return failure(400, "Se requiere confirmar la emisión y un identificador de solicitud.");
    const confirmedEnvironment = "confirmedEnvironment" in body ? body.confirmedEnvironment : undefined;
    if (!isExplicitArcaEnvironment(confirmedEnvironment)) return failure(400, "Se requiere confirmar explícitamente el entorno fiscal de la emisión.");
    assertConfirmedEmissionEnvironment(confirmedEnvironment, process.env);
    assertEmissionConfiguration(process.env);
    const db = getDb();
    const batchBinding = "batchBinding" in body ? body.batchBinding : undefined;
    if (batchBinding !== undefined && (typeof batchBinding !== "string" || !/^[a-f0-9]{64}$/.test(batchBinding))) {
      return failure(400, "Resumen de lote inválido.");
    }
    if (confirmedEnvironment === "production" && selectedBatchBinding(process.env) &&
        (kind !== "batch" || !("checkedIssuer" in body) || body.checkedIssuer !== true ||
         !("checkedSales" in body) || body.checkedSales !== true)) {
      return failure(400, "Confirmá la empresa, el punto de venta y la selección del lote.");
    }
    const request = await createEmissionRequest(db, body.requestId, kind === "invoice" ? { invoiceId: id } : { batchId: id }, confirmedEnvironment, retry, process.env, expectedAttempt, batchBinding);
    const dispatch = await dispatchEmissionRequest(db, request.id, event => inngest.send(event), confirmedEnvironment, process.env, request.attempt);
    const current = await getEmissionRequest(db, request.id);
    return NextResponse.json({ request: current, ...dispatch, message: dispatch.dispatched ? "Solicitud de emisión programada. Consulte los resultados por comprobante." : "Solicitud guardada; programación pendiente. Reintente la misma solicitud, sin crear otra." }, { status: 202 });
  } catch (error) {
    if (error instanceof EmissionConfigurationError) return NextResponse.json({ error: error.publicMessage, code: error.code, correlationId }, { status: error.status });
    if (error instanceof EmissionRequestError || error instanceof BatchError) return failure(error.status, error.message, error instanceof EmissionRequestError ? error.requestId : undefined);
    console.error(`[request-emission] ${correlationId} failed`, error);
    return failure(500, "No se pudo confirmar la solicitud. Consulte el estado y reintente con el mismo identificador.");
  }
}
