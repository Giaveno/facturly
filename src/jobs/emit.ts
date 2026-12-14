import { NonRetriableError } from "inngest";
import { inngest } from "@/lib/inngest/client";
import { getDb } from "@/lib/db/client";
import { buildArcaGateway } from "@/lib/emission/gateway";
import { readEmissionsEnabled } from "@/adapters/arca/emissions";
import { executeEmissionRequest, loadEmissionRequestForAttempt, markEmissionAttemptFailed } from "@/lib/emission/request-emission";
import { assertGatewayEnvironment } from "@/lib/emission/environment";
import { tracePhase, withEmissionTrace } from "@/lib/emission/trace";
import { isUuid } from "@/lib/uuid";

function readAttempt(data: unknown) {
  if (!data || typeof data !== "object" || !("requestId" in data) || !("attempt" in data) || !("idempotencyKey" in data)) return null;
  const { requestId, attempt, idempotencyKey } = data;
  return typeof requestId === "string" && isUuid(requestId) && typeof attempt === "string" && isUuid(attempt) && idempotencyKey === `${requestId}:${attempt}`
    ? { requestId, attempt } : null;
}

export const emitBatchJob = inngest.createFunction({
  id: "emit/batch",
  triggers: [{ event: "emit/batch.requested" }],
  retries: 3,
  timeouts: { finish: "30m" },
  idempotency: "event.data.idempotencyKey",
  onFailure: async ({ event, step }) => {
    const original = event.data.event;
    const input = original?.name === "emit/batch.requested" && readAttempt(original.data);
    if (!input) return;
    await step.run("close-failed-emission-attempt", () => markEmissionAttemptFailed(getDb(), input.requestId, input.attempt));
  },
}, async ({ event, step }) => withEmissionTrace(event.id ?? "emit/batch", async () => {
  tracePhase("job_received", { job: "emit/batch", eventId: event.id });
  const input = readAttempt(event.data);
  if (!input) {
    throw new Error("Se requiere una solicitud explícita de emisión persistida.");
  }
  const { requestId, attempt } = input;
  // A successful "skip" would leave a dispatched request with all items queued
  // and no way to establish that its run ended. Inngest closes it via onFailure.
  if (!readEmissionsEnabled()) throw new NonRetriableError("La emisión está deshabilitada en el worker.");
  const db = getDb();
  // Validate outside step.run so memoized issuance steps cannot bypass the guard.
  const request = await loadEmissionRequestForAttempt(db, requestId, attempt);
  const gateway = buildArcaGateway(db);
  assertGatewayEnvironment(gateway, request.confirmedEnvironment, true);
  const results = await executeEmissionRequest({ db, gateway, env: process.env, environment: request.confirmedEnvironment }, requestId, attempt,
    (invoiceId, operation) => step.run(`emit-invoice-${invoiceId}`, operation));
  return {
    requestId,
    emitted: results.filter(result => result.outcome === "emitted").length,
    alreadyEmitted: results.filter(result => result.outcome === "already_emitted").length,
    failed: results.filter(result => result.outcome.startsWith("failed_")).length,
    outcomes: results.map(({ invoiceId, outcome, stage, category, arcaCode, providerCodes, httpStatus }) => ({ invoiceId, outcome, stage, category, arcaCode, providerCodes, httpStatus })),
  };
}));
