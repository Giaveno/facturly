import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { comprobantes, emissionRequestItems, emissionRequests, invoices, ocrRows, photos } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { lockBatch } from "@/lib/batches/batches";
import { assertEmissionConfiguration } from "@/adapters/arca/emissions";
import type { ArcaEnvironment } from "@/adapters/arca/constants";
import { assertGatewayEnvironment, resolveArcaEnvironment, resolveEmissionEnvironment } from "./environment";
import { isExplicitArcaEnvironment, resolveExplicitArcaEnvironment } from "./presentation-environment";
import { assertSelectedPilotInvoice } from "./production-pilot";
import { emitReviewedBatch, reviewIdempotencyKey } from "./review-emission-service";
import type { ComprobanteEmissionDeps } from "./comprobante-emission-service";
import type { EmissionBatchResult } from "./emission-service";
import { listInvoiceOrigins } from "@/lib/invoices/read-model";
import { isUuid } from "@/lib/uuid";

export type EmissionSelection = { invoiceId: string; batchId?: never } | { batchId: string; invoiceId?: never };
export class EmissionRequestError extends Error {
  constructor(public status: number, message: string, public requestId?: string) { super(message); }
}
export interface EmissionRequestEvent {
  id: string;
  name: "emit/batch.requested";
  data: { requestId: string; attempt: string; idempotencyKey: string };
}
const scopeFor = (selection: EmissionSelection) => selection.invoiceId ? `invoice:${selection.invoiceId}` : `batch:${selection.batchId}`;
const environmentMismatchMessage = "El entorno fiscal confirmado no coincide con el de la solicitud o del servidor. Actualice la página y revise el entorno antes de continuar.";
const missingEnvironmentMessage = "La solicitud no registra un entorno fiscal confirmado. Consulte su estado; no se puede reintentar.";

export function assertConfirmedEmissionEnvironment(confirmed: ArcaEnvironment, env: Record<string, string | undefined>) {
  if (!isExplicitArcaEnvironment(confirmed) || resolveExplicitArcaEnvironment(env) !== confirmed) {
    throw new EmissionRequestError(409, environmentMismatchMessage);
  }
}

function requireStoredEnvironment(stored: unknown, env: Record<string, string | undefined>, confirmed?: ArcaEnvironment): ArcaEnvironment {
  if (!isExplicitArcaEnvironment(stored)) throw new EmissionRequestError(409, missingEnvironmentMessage);
  assertConfirmedEmissionEnvironment(stored, env);
  if (confirmed !== undefined && stored !== confirmed) throw new EmissionRequestError(409, environmentMismatchMessage);
  return stored;
}

export async function getEmissionRequest(db: Db, id: string) {
  const [request] = await db.select().from(emissionRequests).where(eq(emissionRequests.id, id));
  if (!request) return null;
  const items = await db.select().from(emissionRequestItems).where(eq(emissionRequestItems.requestId, id)).orderBy(emissionRequestItems.invoiceId);
  return { ...request, items, retryState: await retryState(db, request, items), outcomes: request.invoiceIds.flatMap(invoiceId => {
    const result = items.find(item => item.invoiceId === invoiceId)?.result;
    return result ? [result] : [];
  }) };
}

type RequestRow = typeof emissionRequests.$inferSelect;
type RequestItem = typeof emissionRequestItems.$inferSelect;
type RetryState = "blocked" | "done" | "active" | "schedule" | "reconcile" | "retry";

async function retryState(db: Db, request: RequestRow, items: RequestItem[]): Promise<RetryState> {
  if (!isExplicitArcaEnvironment(request.confirmedEnvironment)) return "blocked";
  if (!items.some(item => !item.result || item.result.outcome === "failed_transient")) return "done";
  if (!request.failedAt && items.some(item => !item.result)) {
    return request.dispatchedAt || items.some(item => !item.result && item.state === "processing") ? "active" : "schedule";
  }
  const keys = items.filter(item => !item.result || item.result.outcome === "failed_transient").map(item => reviewIdempotencyKey(item.invoiceId));
  const [unresolved] = await db.select({ id: comprobantes.id }).from(comprobantes)
    .where(and(
      eq(comprobantes.ambiente, request.confirmedEnvironment === "production" ? "produccion" : "homologacion"),
      inArray(comprobantes.idempotencyKey, keys),
      inArray(comprobantes.estado, ["pendiente", "incierto"]),
    )).limit(1);
  return unresolved ? "reconcile" : "retry";
}

/** Only the authenticated Inngest terminal-failure callback may call this in production. */
export async function markEmissionAttemptFailed(db: Db, id: string, attempt: string) {
  await db.update(emissionRequests).set({ failedAt: new Date() }).where(and(
    eq(emissionRequests.id, id), eq(emissionRequests.attempt, attempt), isNull(emissionRequests.failedAt),
  ));
}

export async function createEmissionRequest(db: Db, id: string, selection: EmissionSelection, confirmedEnvironment: ArcaEnvironment, retry = false, env: Record<string, string | undefined> = process.env, expectedAttempt?: string) {
  if (!isUuid(id)) throw new EmissionRequestError(400, "Identificador de solicitud inválido.");
  if (retry && (!expectedAttempt || !isUuid(expectedAttempt))) throw new EmissionRequestError(400, "Se requiere el intento observado para reintentar.");
  assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
  const scope = scopeFor(selection);
  await db.transaction(async tx => {
    const [existing] = await tx.select().from(emissionRequests).where(eq(emissionRequests.id, id)).for("update");
    if (existing) {
      if (existing.scope !== scope) throw new EmissionRequestError(409, "La solicitud ya pertenece a otra selección.");
      requireStoredEnvironment(existing.confirmedEnvironment, env, confirmedEnvironment);
      assertEmissionSelectionAllowed(env, existing.invoiceIds);
      const items = await tx.select().from(emissionRequestItems).where(eq(emissionRequestItems.requestId, id));
      const retryableIds = items.filter(item => !item.result || item.result.outcome === "failed_transient").map(item => item.invoiceId);
      if (retry && expectedAttempt !== existing.attempt) throw new EmissionRequestError(409, "Intento de emisión obsoleto. Actualice el estado.", id);
      if (retry && retryableIds.length) {
        const state = await retryState(tx, existing, items);
        if (state === "active") throw new EmissionRequestError(409, "La solicitud sigue programada o en curso. Actualice el estado antes de reintentar.", id);
        if (state === "reconcile") throw new EmissionRequestError(409, "Hay comprobantes pendientes de conciliación. Verifique el resultado fiscal antes de reintentar.", id);
        if (state !== "retry") return; // A failed dispatch is retried without rotating the generation.
        assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
        await tx.update(emissionRequests).set({ attempt: randomUUID(), dispatchedAt: null, failedAt: null }).where(eq(emissionRequests.id, id));
        await tx.update(emissionRequestItems).set({ state: "queued", result: null }).where(and(eq(emissionRequestItems.requestId, id), inArray(emissionRequestItems.invoiceId, retryableIds)));
        assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
      }
      return;
    }
    if (retry) throw new EmissionRequestError(404, "Solicitud de emisión inexistente.");
    let batchId = selection.batchId;
    if (selection.invoiceId) {
      const origin = (await listInvoiceOrigins(tx)).find(row => row.invoiceId === selection.invoiceId);
      if (!origin) throw new EmissionRequestError(404, "Comprobante inexistente.");
      batchId = origin.batchId;
    }
    if (!batchId) throw new EmissionRequestError(400, "Se requiere una selección explícita.");
    await lockBatch(tx, batchId);
    const [concurrent] = await tx.select().from(emissionRequests).where(eq(emissionRequests.id, id)).for("update");
    if (concurrent) {
      if (concurrent.scope !== scope) throw new EmissionRequestError(409, "La solicitud ya pertenece a otra selección.");
      requireStoredEnvironment(concurrent.confirmedEnvironment, env, confirmedEnvironment);
      assertEmissionSelectionAllowed(env, concurrent.invoiceIds);
      return;
    }
    const rows = await tx.select({ invoiceId: invoices.id, status: invoices.status, fiscalState: comprobantes.estado }).from(ocrRows)
      .innerJoin(photos, eq(ocrRows.photoId, photos.id)).leftJoin(invoices, eq(invoices.ocrRowId, ocrRows.id))
      .leftJoin(comprobantes, and(eq(comprobantes.empresaId, invoices.clientId), eq(comprobantes.idempotencyKey, sql`replace(${reviewIdempotencyKey("{id}")}, '{id}', ${invoices.id}::text)`)))
      .where(eq(photos.batchId, batchId));
    const origins = (await listInvoiceOrigins(tx)).filter(row => row.batchId === batchId);
    const known = new Set(rows.flatMap(row => row.invoiceId ? [row.invoiceId] : []));
    for (const origin of origins) {
      if (known.has(origin.invoiceId)) continue;
      const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, origin.invoiceId));
      const [result] = await tx.select().from(comprobantes).where(and(eq(comprobantes.empresaId, origin.clientId), eq(comprobantes.idempotencyKey, reviewIdempotencyKey(origin.invoiceId))));
      if (invoice) rows.push({ invoiceId: invoice.id, status: invoice.status, fiscalState: result?.estado ?? null });
    }
    const selected = selection.invoiceId ? rows.filter(row => row.invoiceId === selection.invoiceId) : rows.filter(row => row.fiscalState !== "aprobado" && !["EMITTED", "REJECTED"].includes(row.status ?? "PENDING"));
    if (!selected.length) throw new EmissionRequestError(409, "No hay comprobantes pendientes de facturar en esta selección.");
    if (selected.some(row => row.status !== "APPROVED" || !row.invoiceId)) {
      throw new EmissionRequestError(409, selection.invoiceId ? "El comprobante todavía no está aprobado." : "El lote tiene comprobantes pendientes de aprobación.");
    }
    const invoiceIds = selected.flatMap(row => row.invoiceId ? [row.invoiceId] : []).sort();
    assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
    assertEmissionSelectionAllowed(env, invoiceIds);
    const [inserted] = await tx.insert(emissionRequests).values({ id, scope, invoiceIds, confirmedEnvironment }).onConflictDoNothing().returning();
    if (!inserted) throw new EmissionRequestError(409, "La solicitud cambió; vuelva a intentar con el mismo identificador.", id);
    for (const invoiceId of invoiceIds) {
      const [owned] = await tx.insert(emissionRequestItems).values({ invoiceId, requestId: id }).onConflictDoNothing().returning();
      if (!owned) {
        const [owner] = await tx.select().from(emissionRequestItems).where(eq(emissionRequestItems.invoiceId, invoiceId));
        throw new EmissionRequestError(409, "El comprobante ya tiene una solicitud de emisión.", owner?.requestId);
      }
    }
    assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
  });
  const request = await getEmissionRequest(db, id);
  if (!request) throw new EmissionRequestError(404, "Solicitud de emisión inexistente.");
  return request;
}

export function assertEmissionSelectionAllowed(env: Record<string, string | undefined>, invoiceIds: string[]) {
  assertEmissionConfiguration(env);
  if (resolveArcaEnvironment(env) === "production") {
    for (const id of invoiceIds) {
      try { assertSelectedPilotInvoice(env, id); }
      catch (error) { throw new EmissionRequestError(409, error instanceof Error ? error.message : "Selección productiva no admitida."); }
    }
  }
}

export async function dispatchEmissionRequest(db: Db, id: string, send: (event: EmissionRequestEvent) => Promise<unknown>, confirmedEnvironment: ArcaEnvironment, env: Record<string, string | undefined> = process.env, expectedAttempt?: string) {
  assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
  const request = await getEmissionRequest(db, id);
  if (!request) throw new EmissionRequestError(404, "Solicitud de emisión inexistente.");
  requireStoredEnvironment(request.confirmedEnvironment, env, confirmedEnvironment);
  assertEmissionSelectionAllowed(env, request.invoiceIds);
  if (expectedAttempt && request.attempt !== expectedAttempt) throw new EmissionRequestError(409, "Intento de emisión obsoleto.", id);
  if (request.dispatchedAt) return { dispatched: true };
  if (request.retryState !== "schedule") return { dispatched: false };
  try {
    const eventId = `${id}:${request.attempt}`;
    await send({ id: eventId, name: "emit/batch.requested", data: { requestId: id, attempt: request.attempt, idempotencyKey: eventId } });
  } catch {
    return { dispatched: false };
  }
  assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
  try {
    const [written] = await db.update(emissionRequests).set({ dispatchedAt: new Date() })
      .where(and(eq(emissionRequests.id, id), eq(emissionRequests.attempt, request.attempt), eq(emissionRequests.confirmedEnvironment, confirmedEnvironment), isNull(emissionRequests.dispatchedAt)))
      .returning();
    if (written) return { dispatched: true };
    const [current] = await db.select().from(emissionRequests).where(eq(emissionRequests.id, id));
    if (current?.attempt !== request.attempt) throw new EmissionRequestError(409, "Intento de emisión obsoleto.", id);
    requireStoredEnvironment(current.confirmedEnvironment, env, confirmedEnvironment);
    return { dispatched: !!current.dispatchedAt };
  } catch (error) {
    if (error instanceof EmissionRequestError) throw error;
    return { dispatched: false };
  }
}

export async function loadEmissionRequestForAttempt(db: Db, id: string, attempt: string, env: Record<string, string | undefined> = process.env) {
  const request = await getEmissionRequest(db, id);
  if (!request) throw new EmissionRequestError(404, "Solicitud de emisión inexistente.");
  if (request.attempt !== attempt) throw new EmissionRequestError(409, "Intento de emisión obsoleto.");
  if (request.failedAt) throw new EmissionRequestError(409, "El intento de emisión ya terminó.");
  const confirmedEnvironment = requireStoredEnvironment(request.confirmedEnvironment, env);
  if (!request.invoiceIds.length || new Set(request.invoiceIds).size !== request.invoiceIds.length || request.items.length !== request.invoiceIds.length || request.invoiceIds.some(invoiceId => !isUuid(invoiceId) || !request.items.some(item => item.invoiceId === invoiceId))) {
    throw new EmissionRequestError(409, "La selección de emisión no coincide con su solicitud.");
  }
  assertEmissionSelectionAllowed(env, request.invoiceIds);
  return { ...request, confirmedEnvironment };
}

type Checkpoint = (invoiceId: string, operation: () => Promise<EmissionBatchResult>) => Promise<EmissionBatchResult>;
export async function executeEmissionRequest(deps: ComprobanteEmissionDeps, id: string, attempt: string, checkpoint: Checkpoint = (_id, operation) => operation()) {
  const env = deps.env ?? process.env;
  const request = await loadEmissionRequestForAttempt(deps.db, id, attempt, env);
  const { confirmedEnvironment } = request;
  const assertIssuanceEnvironment = () => {
    assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
    const effective = resolveEmissionEnvironment(env, deps.environment);
    assertGatewayEnvironment(deps.gateway, effective);
  };
  function assertActiveAttempt(current: RequestRow | undefined) {
    if (current?.attempt !== attempt) throw new EmissionRequestError(409, "Intento de emisión obsoleto.");
    if (current.failedAt) throw new EmissionRequestError(409, "El intento de emisión ya terminó.");
    requireStoredEnvironment(current.confirmedEnvironment, env, confirmedEnvironment);
  }
  const emissionDeps = {
    ...deps, environment: confirmedEnvironment, assertIssuanceEnvironment,
    beforeReserve: async (tx: Db) => {
      // Fence stale workers under the same lock the retry uses. If a reservation
      // already exists, retry cannot rotate while it still needs consultation.
      const [current] = await tx.select().from(emissionRequests).where(eq(emissionRequests.id, id)).for("update");
      assertActiveAttempt(current);
    },
  };
  assertIssuanceEnvironment();
  const outcomes: EmissionBatchResult[] = [];
  for (const invoiceId of request.invoiceIds) {
    const item = request.items.find(candidate => candidate.invoiceId === invoiceId);
    if (!item) throw new EmissionRequestError(409, "La selección de emisión no coincide con su solicitud.");
    if (item.result) { outcomes.push(item.result); continue; }
    const result = await checkpoint(invoiceId, async () => {
      const cached = await deps.db.transaction(async tx => {
        const [current] = await tx.select().from(emissionRequests).where(eq(emissionRequests.id, id)).for("update");
        assertActiveAttempt(current);
        const [owned] = await tx.select().from(emissionRequestItems).where(and(eq(emissionRequestItems.invoiceId, invoiceId), eq(emissionRequestItems.requestId, id)));
        if (!owned) throw new EmissionRequestError(409, "La selección de emisión no coincide con su solicitud.");
        assertIssuanceEnvironment();
        if (owned.result) return owned.result;
        await tx.update(emissionRequestItems).set({ state: "processing" }).where(eq(emissionRequestItems.invoiceId, invoiceId));
        return null;
      });
      if (cached) return cached;
      assertIssuanceEnvironment();
      const [outcome] = await emitReviewedBatch(emissionDeps, [invoiceId]);
      if (!outcome) throw new Error("Missing explicit emission result");
      return deps.db.transaction(async tx => {
        const [current] = await tx.select().from(emissionRequests).where(eq(emissionRequests.id, id)).for("update");
        if (current?.attempt !== attempt) throw new EmissionRequestError(409, "Intento de emisión obsoleto.");
        if (current.confirmedEnvironment !== confirmedEnvironment) throw new EmissionRequestError(409, environmentMismatchMessage);
        const [previous] = await tx.select().from(emissionRequestItems).where(and(eq(emissionRequestItems.invoiceId, invoiceId), eq(emissionRequestItems.requestId, id)));
        if (previous?.result && (!previous.result.outcome.startsWith("failed_") || outcome.outcome.startsWith("failed_"))) return previous.result;
        const [stored] = await tx.update(emissionRequestItems).set({ state: "completed", result: outcome }).where(and(eq(emissionRequestItems.invoiceId, invoiceId), eq(emissionRequestItems.requestId, id))).returning();
        if (!stored?.result) throw new Error("Missing durable emission result");
        return stored.result;
      });
    });
    // A memoized checkpoint can return without calling its operation.
    assertIssuanceEnvironment();
    outcomes.push(result);
  }
  return outcomes;
}
