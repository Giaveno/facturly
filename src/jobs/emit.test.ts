import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmissionBatchResult, EmissionOutcome } from "@/lib/emission/emission-service";
vi.mock("@/lib/emission/request-emission", () => ({ executeEmissionRequest: vi.fn(), loadEmissionRequestForAttempt: vi.fn() }));
vi.mock("@/lib/emission/gateway", () => ({ buildArcaGateway: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/adapters/arca/emissions", () => ({ readEmissionsEnabled: vi.fn(() => true) }));
import { executeEmissionRequest, loadEmissionRequestForAttempt } from "@/lib/emission/request-emission";
import { buildArcaGateway } from "@/lib/emission/gateway";
import { readEmissionsEnabled } from "@/adapters/arca/emissions";
import { emitBatchJob } from "./emit";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { registerGatewayEnvironment } from "@/lib/emission/environment";

const requestId = "11111111-1111-4111-8111-111111111111";
const attempt = "22222222-2222-4222-8222-222222222222";
const runJob = (data: Record<string, unknown> = { requestId, attempt, idempotencyKey: `${requestId}:${attempt}` }) => (emitBatchJob as unknown as { fn: (ctx: unknown) => Promise<unknown> }).fn({
  event: { data },
  step: { run: async (_id: string, run: () => unknown) => run() },
});
afterEach(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readEmissionsEnabled).mockReturnValue(true);
  vi.mocked(loadEmissionRequestForAttempt).mockResolvedValue({ id: requestId, scope: "batch:synthetic", invoiceIds: ["invoice-1"], confirmedEnvironment: "homologacion", attempt, createdAt: new Date("2026-10-29T12:00:00Z"), dispatchedAt: null, failedAt: null, retryState: "schedule", items: [], outcomes: [] });
  const gateway = new ArcaGatewayFake();
  registerGatewayEnvironment(gateway, "homologacion");
  vi.mocked(buildArcaGateway).mockReturnValue(gateway);
});
it("rejects a delayed production request for an unselected ticket before constructing the gateway", async () => {
  vi.stubEnv("ARCA_ENV", "production"); vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", "other-ticket");
  vi.mocked(loadEmissionRequestForAttempt).mockRejectedValueOnce(new Error("El piloto productivo requiere el ticket revisado seleccionado."));
  await expect(runJob()).rejects.toThrow("El piloto productivo requiere el ticket revisado seleccionado.");
  expect(buildArcaGateway).not.toHaveBeenCalled(); expect(executeEmissionRequest).not.toHaveBeenCalled();
});
it("rejects a wrong or undeclared gateway before executing the request", async () => {
  const gateway = new ArcaGatewayFake();
  vi.mocked(buildArcaGateway).mockReturnValue(gateway);
  await expect(runJob()).rejects.toThrow("El ambiente ARCA de la dependencia no coincide");
  registerGatewayEnvironment(gateway, "production");
  await expect(runJob()).rejects.toThrow("El ambiente ARCA de la dependencia no coincide");
  expect(executeEmissionRequest).not.toHaveBeenCalled();
});
it.each([{}, { invoiceIds: ["invoice-1"] }, { requestId, attempt, idempotencyKey: "different-key" }])("rejects unverified event data %j instead of sweeping approvals", async data => {
  await expect(runJob(data)).rejects.toThrow("Se requiere una solicitud explícita de emisión persistida.");
  expect(loadEmissionRequestForAttempt).not.toHaveBeenCalled(); expect(buildArcaGateway).not.toHaveBeenCalled(); expect(executeEmissionRequest).not.toHaveBeenCalled();
});
describe("emission job truthful safe summary", () => {
  it("fails terminally before constructing the gateway when emissions are disabled", async () => {
    vi.mocked(readEmissionsEnabled).mockReturnValue(false);
    await expect(runJob()).rejects.toMatchObject({ name: "NonRetriableError", message: expect.stringContaining("deshabilitada") });
    expect(loadEmissionRequestForAttempt).not.toHaveBeenCalled(); expect(buildArcaGateway).not.toHaveBeenCalled(); expect(executeEmissionRequest).not.toHaveBeenCalled();
  });
  it("reports zero emitted when all rows failed, with safe actionable outcomes", async () => {
    vi.mocked(executeEmissionRequest).mockResolvedValue([{ invoiceId: "invoice-1", outcome: "failed_permanent", error: "SECRET_RAW_SOAP", arcaCode: "11002", stage: "ultimo", category: "provider-errors", providerCodes: [11002] }]);
    const summary = await runJob();
    expect(summary).toEqual({ requestId, emitted: 0, alreadyEmitted: 0, failed: 1, outcomes: [{ invoiceId: "invoice-1", outcome: "failed_permanent", arcaCode: "11002", stage: "ultimo", category: "provider-errors", providerCodes: [11002] }] });
    expect(JSON.stringify(summary)).not.toContain("SECRET");
  });
  it("distinguishes newly emitted, already emitted and each failure", async () => {
    const outcomes: EmissionOutcome[] = ["emitted", "already_emitted", "failed_transient", "failed_permanent", "failed_collision"];
    vi.mocked(executeEmissionRequest).mockResolvedValue(outcomes.map((outcome, i) => ({ invoiceId: `invoice-${i}`, outcome })));
    expect(await runJob()).toMatchObject({ requestId, emitted: 1, alreadyEmitted: 1, failed: 3 });
  });
});
it("passes a separate checkpoint per durable invoice into the request executor", async () => {
  const steps: string[] = [];
  vi.mocked(executeEmissionRequest).mockImplementation(async (_deps, _request, _attempt, checkpoint) => {
    if (!checkpoint) throw new Error("Missing checkpoint");
    const results: EmissionBatchResult[] = [];
    for (const invoiceId of ["one", "two"]) results.push(await checkpoint(invoiceId, async () => ({ invoiceId, outcome: "emitted" })));
    return results;
  });
  await (emitBatchJob as unknown as { fn: (ctx: unknown) => Promise<unknown> }).fn({
    event: { id: "job-checkpoint", data: { requestId, attempt, idempotencyKey: `${requestId}:${attempt}` } },
    step: { run: async (id: string, work: () => unknown) => { steps.push(id); return work(); } },
  });
  expect(steps).toEqual(["emit-invoice-one", "emit-invoice-two"]);
  expect(loadEmissionRequestForAttempt).toHaveBeenCalledBefore(vi.mocked(buildArcaGateway));
});
