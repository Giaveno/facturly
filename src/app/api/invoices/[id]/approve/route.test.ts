import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: vi.fn(), isUnauthorizedError: () => false }));
vi.mock("@/lib/db/client", () => ({ getDb: vi.fn(() => ({})) }));
vi.mock("@/lib/emission/gateway", () => ({ buildArcaGateway: vi.fn() }));
vi.mock("@/lib/review/workflow", async original => ({ ...await original<typeof import("@/lib/review/workflow")>(), approveInvoice: vi.fn(async () => ({ id: "11111111-1111-4111-8111-111111111111", status: "APPROVED" })) }));
vi.mock("@/lib/inngest/client", () => ({ inngest: { send: vi.fn() } }));
import { approveInvoice, InvoiceStateError } from "@/lib/review/workflow";
import { getDb } from "@/lib/db/client";
import { inngest } from "@/lib/inngest/client";
import { POST } from "./route";
const id = "11111111-1111-4111-8111-111111111111";
const expected = { rowId: id, name: "Venta", date: "2026-10-29", amount: 10000, cuit: "", recipientMode: "consumer_final", taxRate: null, issuerCuit: "20123456786", issuerName: "Emisor", issuerCondition: "monotributista", ptoVta: 1, environment: "production" };
const request = (patch = {}) => new Request(`https://app.example.com/api/invoices/${id}/approve`, { method: "POST", headers: { origin: "https://app.example.com", host: "app.example.com" }, body: JSON.stringify({ expected: { ...expected, ...patch } }) });
const context = () => ({ params: Promise.resolve({ id }) });
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("ARCA_ENV", "production"); vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", id); });
afterEach(() => vi.unstubAllEnvs());
it.each([undefined, "", "another-ticket"])("rejects selection %s before approval or event dispatch", async selected => {
  vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", selected);
  const response = await POST(request(), context());
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: "El piloto productivo requiere el ticket revisado seleccionado." });
  expect(getDb).not.toHaveBeenCalled(); expect(approveInvoice).not.toHaveBeenCalled(); expect(inngest.send).not.toHaveBeenCalled();
});
it.each([{ issuerCondition: "ri" }, { issuerCondition: "exento" }, { recipientMode: "identified", cuit: "30710145764" }])("rejects unsupported scope %j before approval or events", async patch => {
  const response = await POST(request(patch), context());
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: "El piloto productivo solo admite Factura C, monotributista, ARS y consumidor final." });
  expect(getDb).not.toHaveBeenCalled(); expect(approveInvoice).not.toHaveBeenCalled(); expect(inngest.send).not.toHaveBeenCalled();
});
it("dispatches only after the selected production ticket is approved", async () => {
  const response = await POST(request(), context());
  expect(response.status).toBe(200); expect(await response.json()).toEqual({ id, status: "APPROVED" });
  expect(approveInvoice).toHaveBeenCalledWith({}, undefined, id, undefined, expected, "production");
  expect(inngest.send).toHaveBeenCalledWith({ name: "emit/batch.requested", data: { invoiceIds: [id], idempotencyKey: id } });
});
it("does not dispatch when current stored approval context rejects a plausible display snapshot", async () => {
  vi.mocked(approveInvoice).mockRejectedValueOnce(new InvoiceStateError(id, "REVIEWED", "approve", "changed snapshot"));
  const response = await POST(request(), context());
  expect(response.status).toBe(409); expect(inngest.send).not.toHaveBeenCalled();
});
it("preserves homologation approval dispatch", async () => {
  vi.stubEnv("ARCA_ENV", "homologacion"); vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", undefined);
  const response = await POST(request({ environment: "homologacion" }), context());
  expect(response.status).toBe(200); expect(await response.json()).toEqual({ id, status: "APPROVED" });
  expect(inngest.send).toHaveBeenCalledWith({ name: "emit/batch.requested", data: { invoiceIds: [id], idempotencyKey: id } });
});
