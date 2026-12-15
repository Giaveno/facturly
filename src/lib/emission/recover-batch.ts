import { splitPilotScope } from "./batch-pilot-config";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { ArcaEnvironment } from "@/adapters/arca/constants";
import { readEmissionsEnabled } from "@/adapters/arca/emissions";
import { writeAudit } from "@/lib/audit/audit";
import { comprobantes, emissionRequestItems, emissionRequests, emissionSeriesClaims, invoices, issuedInvoices } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import type { ArcaGateway } from "@/ports/arca-gateway";
import { reconcileSeriesClaim, seriesKey } from "./series-claim";
import { verifyComprobante } from "./comprobante-emission-service";
import { assertConfirmedEmissionEnvironment, EmissionRequestError } from "./request-emission";
import { reviewIdempotencyKey } from "./review-emission-service";

interface Recovery {
  batchId: string;
  requestId: string;
  attempt: string;
  environment: ArcaEnvironment;
}

interface Dependencies {
  db: Db;
  gateway: () => ArcaGateway;
  env: Record<string, string | undefined>;
  now?: () => Date;
}

async function lockAttempt(db: Db, input: Recovery) {
  const [request] = await db.select().from(emissionRequests)
    .where(eq(emissionRequests.id, input.requestId)).for("update");
  if (!request || splitPilotScope(request.scope).scope !== "batch:" + input.batchId) {
    throw new EmissionRequestError(404, "La solicitud no pertenece a este lote.");
  }
  if (request.attempt !== input.attempt || request.confirmedEnvironment !== input.environment) {
    throw new EmissionRequestError(409, "Cambió el intento o el entorno. Actualizá el estado del lote.");
  }
  return request;
}

async function readItems(db: Db, requestId: string) {
  return db.select({
    invoiceId: invoices.id, itemState: emissionRequestItems.state, result: emissionRequestItems.result, company: invoices.clientId,
    snapshot: invoices.approvalSnapshot, type: invoices.cbteTipo,
    fiscalId: comprobantes.id, state: comprobantes.estado, environment: comprobantes.ambiente, cae: comprobantes.cae,
  }).from(emissionRequestItems)
    .innerJoin(invoices, eq(invoices.id, emissionRequestItems.invoiceId))
    .leftJoin(comprobantes, and(eq(comprobantes.empresaId, invoices.clientId),
      eq(comprobantes.idempotencyKey, sql`replace(${reviewIdempotencyKey("{id}")}, '{id}', ${invoices.id}::text)`)))
    .where(eq(emissionRequestItems.requestId, requestId));
}

// A worker can die after claiming a series but before reserving a number.
// Only release an expired generation when both fiscal ledgers are clear.
async function checkProcessingSeries(db: Db, items: Awaited<ReturnType<typeof readItems>>, environment: ArcaEnvironment, now: number) {
  const checked = new Set<string>();
  for (const { itemState, snapshot, type } of items) {
    if (itemState !== "processing") continue;
    if (!snapshot || snapshot.environment !== environment || !type) {
      throw new EmissionRequestError(409, "No se pudo verificar la serie fiscal original.");
    }
    const { issuerCuit, ptoVta } = snapshot;
    const key = seriesKey(environment, issuerCuit, ptoVta, type);
    if (checked.has(key)) continue;
    checked.add(key);
    const [claim] = await db.select().from(emissionSeriesClaims).where(eq(emissionSeriesClaims.seriesKey, key));
    if (!claim?.owner) continue;
    if (claim.leaseExpiresAtMs > now) {
      throw new EmissionRequestError(409, "La serie todavía está en uso. Esperá a que termine el período de seguridad y volvé a recuperar el lote.");
    }
    if (claim.uncertain) continue;
    const [pending] = await db.select({ id: comprobantes.id }).from(comprobantes).where(and(
      eq(comprobantes.ambiente, environment === "production" ? "produccion" : "homologacion"),
      eq(comprobantes.emisorCuit, issuerCuit), eq(comprobantes.ptoVta, ptoVta), eq(comprobantes.cbteTipo, type),
      inArray(comprobantes.estado, ["pendiente", "incierto"]),
    )).limit(1);
    if (pending) continue;
    const [legacy] = await db.select({ id: issuedInvoices.id }).from(issuedInvoices).where(and(
      eq(issuedInvoices.cuit, issuerCuit), eq(issuedInvoices.ptoVta, ptoVta), eq(issuedInvoices.cbteTipo, type),
      isNull(issuedInvoices.cae), or(eq(issuedInvoices.environment, environment), isNull(issuedInvoices.environment)),
    )).limit(1);
    if (!legacy) await reconcileSeriesClaim(db, claim);
  }
}

// A persisted attempt change invalidates delayed jobs at both the checkpoint
// and the reservation lock. No elapsed-time inference about the queue is needed.
export async function recoverBatch(deps: Dependencies, input: Recovery) {
  const { db, env } = deps;
  assertConfirmedEmissionEnvironment(input.environment, env);
  if (readEmissionsEnabled(env)) throw new EmissionRequestError(409, "Pausá la emisión antes de recuperar el lote.");
  const environment = input.environment === "production" ? "produccion" : "homologacion";
  const attempt = randomUUID();
  const reservations = await db.transaction(async tx => {
    const request = await lockAttempt(tx, input);
    const items = await readItems(tx, request.id);
    const ids = new Set(items.map(item => item.invoiceId));
    if (!ids.size || request.invoiceIds.length !== ids.size || !request.invoiceIds.every(id => ids.delete(id)) ||
        items.some(item => item.environment && item.environment !== environment)) {
      throw new EmissionRequestError(409, "La selección fiscal no coincide con la solicitud original.");
    }
    const unfinished = items.filter(item => !item.result || item.result.outcome === "failed_transient");
    if (!unfinished.length) throw new EmissionRequestError(409, "El lote ya tiene resultados definitivos.");
    if (!request.dispatchedAt && !request.failedAt && !items.some(item => item.itemState === "processing")) {
      throw new EmissionRequestError(409, "La solicitud todavía está pendiente de programación.");
    }
    await checkProcessingSeries(tx, unfinished, input.environment, deps.now?.().getTime() ?? Date.now());
    await tx.update(emissionRequests).set({ attempt, failedAt: new Date(), dispatchedAt: null })
      .where(eq(emissionRequests.id, request.id));
    await writeAudit(tx, { actor: "accountant", action: "emission.batch_paused",
      payload: { ...input, replacementAttempt: attempt, unfinished: unfinished.length } });
    return unfinished.filter(item => item.state === "pendiente" || item.state === "incierto");
  });

  // A network interruption here leaves an invalidated worker and durable
  // reservations. The next recovery reads the same rows and consults again.
  for (const item of reservations) {
    if (!item.fiscalId) continue;
    try {
      await verifyComprobante({ db, gateway: deps.gateway(), env, environment: input.environment, now: deps.now }, item.fiscalId, item.company);
    } catch {
      // A live claim, an unavailable provider or an inconclusive reply remains blocked.
    }
  }

  return db.transaction(async tx => {
    const request = await lockAttempt(tx, { ...input, attempt });
    const items = await readItems(tx, request.id);
    const approved: string[] = [];
    const rejected: string[] = [];
    const pending: string[] = [];
    let unresolved = 0;
    for (const item of items) {
      if (item.result && item.result.outcome !== "failed_transient") continue;
      if (!item.fiscalId) pending.push(item.invoiceId);
      else if (item.environment !== environment) throw new EmissionRequestError(409, "El entorno fiscal cambió.");
      else if (item.state === "aprobado" && item.cae) approved.push(item.invoiceId);
      else if (item.state === "rechazado") rejected.push(item.invoiceId);
      else unresolved++;
    }
    for (const [ids, outcome] of [[approved, "already_emitted"], [rejected, "failed_permanent"]] as const) {
      if (!ids.length) continue;
      await tx.update(emissionRequestItems).set({
        state: "completed",
        result: sql`jsonb_build_object('invoiceId', ${emissionRequestItems.invoiceId}, 'outcome', ${outcome}::text)`,
      }).where(and(eq(emissionRequestItems.requestId, request.id), inArray(emissionRequestItems.invoiceId, ids)));
    }
    if (pending.length) {
      await tx.update(emissionRequestItems).set({ state: "queued", result: null })
        .where(and(eq(emissionRequestItems.requestId, request.id), inArray(emissionRequestItems.invoiceId, pending)));
    }
    const result = { recovered: approved.length, rejected: rejected.length, pending: pending.length, unresolved };
    await writeAudit(tx, { actor: "accountant", action: "emission.batch_recovered",
      payload: { requestId: request.id, batchId: input.batchId, attempt, ...result } });
    return result;
  });
}
