import { splitPilotScope, selectedBatchBinding } from "./batch-pilot-config";
import { verifyPilotBatch } from "./batch-admission";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { comprobantes, emissionRequestItems, emissionRequests } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { batchEmissionRows, pendingBatchRows, summarizeBatch } from "./batch-summary";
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
  return { ...request, ...splitPilotScope(request.scope), items, retryState: await retryState(db, request, items), outcomes: request.invoiceIds.flatMap(invoiceId => {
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

export async function createEmissionRequest(db: Db, id: string, selection: EmissionSelection, confirmedEnvironment: ArcaEnvironment, retry = false, env: Record<string, string | undefined> = process.env, expectedAttempt?: string, batchBinding?: string) {
  if (!isUuid(id)) throw new EmissionRequestError(400, "Identificador de solicitud inválido.");
  if (retry && (!expectedAttempt || !isUuid(expectedAttempt))) throw new EmissionRequestError(400, "Se requiere el intento observado para reintentar.");
  assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
  const selectedBinding = confirmedEnvironment === "production" ? selectedBatchBinding(env) : null;
  if (selectedBinding && (!selection.batchId || batchBinding !== selectedBinding)) {
    throw new EmissionRequestError(409, "Confirmá el resumen original del lote autorizado.");
  }
  const scope = scopeFor(selection) + (selectedBinding ? ":" + selectedBinding : "");
  await db.transaction(async tx => {
    const [existing] = await tx.select().from(emissionRequests).where(eq(emissionRequests.id, id)).for("update");
    if (existing) {
      if (existing.scope !== scope) throw new EmissionRequestError(409, "La solicitud ya pertenece a otra selección.");
      requireStoredEnvironment(existing.confirmedEnvironment, env, confirmedEnvironment);
      await validateSelection(tx, env, existing.invoiceIds, splitPilotScope(existing.scope));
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
      await validateSelection(tx, env, concurrent.invoiceIds, splitPilotScope(concurrent.scope));
      return;
    }
    const rows = await batchEmissionRows(tx, batchId);
    const selected = selection.invoiceId ? rows.filter(row => row.invoiceId === selection.invoiceId) : pendingBatchRows(rows);
    if (selection.batchId && batchBinding !== undefined) {
      const summary = summarizeBatch(rows);
      if (!summary.amounts || summary.environment !== confirmedEnvironment || summary.binding !== batchBinding) {
        throw new EmissionRequestError(409, "Cambió el lote. Actualizá el resumen y volvé a confirmar.");
      }
    }
    if (!selected.length) throw new EmissionRequestError(409, "No hay comprobantes pendientes de facturar en esta selección.");
    if (selected.some(row => row.status !== "APPROVED" || !row.invoiceId)) {
      throw new EmissionRequestError(409, selection.invoiceId ? "El comprobante todavía no está aprobado." : "El lote tiene comprobantes pendientes de aprobación.");
    }
    const invoiceIds = selected.flatMap(row => row.invoiceId ? [row.invoiceId] : []).sort();
    assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
    await validateSelection(tx, env, invoiceIds, splitPilotScope(scope));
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

async function validateSelection(db: Db, env: Record<string, string | undefined>, ids: string[],
  selection: { scope: string; pilotBinding?: string }) {
  assertEmissionConfiguration(env);
  if (!selection.pilotBinding && !selectedBatchBinding(env)) {
    assertEmissionSelectionAllowed(env, ids);
    return;
  }
  if (!selection.pilotBinding || !selectedBatchBinding(env)) throw new EmissionRequestError(409, "Lote sin autorización vigente.");
  try {
    return await verifyPilotBatch(db, env, selection.scope, ids, selection.pilotBinding);
  } catch {
    throw new EmissionRequestError(409, "Revisá el lote original, sus aprobaciones y los topes del piloto.");
  }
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
  await validateSelection(db, env, request.invoiceIds, request);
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
  await validateSelection(db, env, request.invoiceIds, request);
  return { ...request, confirmedEnvironment };
}

type Checkpoint = (invoiceId: string, operation: () => Promise<EmissionBatchResult>) => Promise<EmissionBatchResult>;
export async function executeEmissionRequest(deps: ComprobanteEmissionDeps, id: string, attempt: string, checkpoint: Checkpoint = (_id, operation) => operation()) {
  const env = deps.env ?? process.env;
  const request = await loadEmissionRequestForAttempt(deps.db, id, attempt, env);
  const { confirmedEnvironment } = request;
  const assertIssuanceEnvironment = () => {
    if (request.pilotBinding && selectedBatchBinding(env) !== request.pilotBinding)
      throw new EmissionRequestError(409, "Cambió la autorización del lote.");
    assertConfirmedEmissionEnvironment(confirmedEnvironment, env);
    const effective = resolveEmissionEnvironment(env, deps.environment);
    assertGatewayEnvironment(deps.gateway, effective);
  };
  function assertActiveAttempt(current: RequestRow | undefined) {
    if (current?.attempt !== attempt) throw new EmissionRequestError(409, "Intento de emisión obsoleto.");
    if (current.scope !== request.scope + (request.pilotBinding ? ":" + request.pilotBinding : "") ||
        JSON.stringify(current.invoiceIds) !== JSON.stringify(request.invoiceIds))
      throw new EmissionRequestError(409, "Cambió la selección de la solicitud.");
    if (current.failedAt) throw new EmissionRequestError(409, "El intento de emisión ya terminó.");
    requireStoredEnvironment(current.confirmedEnvironment, env, confirmedEnvironment);
  }
  const emissionDeps = {
    ...deps, environment: confirmedEnvironment, assertIssuanceEnvironment,
    verifyBatchBeforeDispatch: request.pilotBinding ? async () => {
      const live = await loadEmissionRequestForAttempt(deps.db, id, attempt, env);
      if (live.pilotBinding !== request.pilotBinding || live.scope !== request.scope)
        throw new EmissionRequestError(409, "La autorización original del lote cambió.");
    } : undefined,
    beforeReserve: async (tx: Db) => {
      // Fence stale workers under the same lock the retry uses. If a reservation
      // already exists, retry cannot rotate while it still needs consultation.
      const [current] = await tx.select().from(emissionRequests).where(eq(emissionRequests.id, id)).for("update");
      assertActiveAttempt(current);
      if (request.pilotBinding) await validateSelection(tx, env, request.invoiceIds, request);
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
      const pilot = request.pilotBinding ? await validateSelection(deps.db, env, request.invoiceIds, request) : undefined;
      const candidate = pilot?.find(row => row.invoiceId === invoiceId);
      if (request.pilotBinding && !candidate) throw new EmissionRequestError(409, "Comprobante fuera del lote.");
      const [outcome] = await emitReviewedBatch({ ...emissionDeps, batchPilot: candidate && request.pilotBinding ?
        { candidate, binding: request.pilotBinding } : undefined }, [invoiceId]);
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
