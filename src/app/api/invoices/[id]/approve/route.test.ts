import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: vi.fn(), isUnauthorizedError: () => false }));
vi.mock("@/lib/db/client", () => ({ getDb: vi.fn(() => ({})) }));
vi.mock("@/lib/emission/gateway", () => ({ buildArcaGateway: vi.fn() }));
vi.mock("@/lib/review/workflow", async original => ({ ...await original<typeof import("@/lib/review/workflow")>(), loadInvoiceContext: vi.fn(), approveInvoice: vi.fn(async () => ({ id: "11111111-1111-4111-8111-111111111111", status: "APPROVED" })) }));
vi.mock("@/lib/review/recipient-condition", () => ({ lookupVerifiedRecipientCondition: vi.fn() }));
vi.mock("@/lib/inngest/client", () => ({ inngest: { send: vi.fn() } }));
import { approveInvoice, InvoiceStateError, loadInvoiceContext } from "@/lib/review/workflow";
import { lookupVerifiedRecipientCondition } from "@/lib/review/recipient-condition";
import { getDb } from "@/lib/db/client";
import { inngest } from "@/lib/inngest/client";
import { POST } from "./route";
const id = "11111111-1111-4111-8111-111111111111";
const expected = { rowId: id, name: "Venta", date: "2026-10-29", amount: 10000, cuit: "", recipientMode: "consumer_final", taxRate: null, issuerCuit: "20123456786", issuerName: "Emisor", issuerCondition: "monotributista", ptoVta: 1, environment: "production" };
const request = (patch = {}, options = {}) => new Request(`https://app.example.com/api/invoices/${id}/approve`, { method: "POST", headers: { origin: "https://app.example.com", host: "app.example.com" }, body: JSON.stringify({ expected: { ...expected, ...patch }, ...options }) });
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
it("keeps the selected production approval pending without dispatch", async () => {
  const response = await POST(request(), context());
  expect(response.status).toBe(200); expect(await response.json()).toEqual({ id, status: "APPROVED" });
  expect(approveInvoice).toHaveBeenCalledWith({}, undefined, id, undefined, expected, "production");
  expect(inngest.send).not.toHaveBeenCalled();
});
it("does not dispatch when current stored approval context rejects a plausible display snapshot", async () => {
  vi.mocked(approveInvoice).mockRejectedValueOnce(new InvoiceStateError(id, "REVIEWED", "approve", "changed snapshot"));
  const response = await POST(request(), context());
  expect(response.status).toBe(409); expect(inngest.send).not.toHaveBeenCalled();
});
it("preserves homologation approval without dispatch", async () => {
  vi.stubEnv("ARCA_ENV", "homologacion"); vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", undefined);
  const response = await POST(request({ environment: "homologacion" }), context());
  expect(response.status).toBe(200); expect(await response.json()).toEqual({ id, status: "APPROVED" });
  expect(inngest.send).not.toHaveBeenCalled();
});

const identified = { environment: "homologacion", recipientMode: "identified", cuit: "30710145764" };
it("checks the stored identified recipient before previewing without approval or dispatch", async () => {
  vi.stubEnv("ARCA_ENV", "homologacion");
  vi.mocked(loadInvoiceContext).mockResolvedValue({
    invoice: { status: "REVIEWED" },
    row: { id, fields: { amount: expected.amount, name: expected.name, date: expected.date }, recipientMode: "identified", cuit: identified.cuit, taxRate: null },
    client: { cuit: expected.issuerCuit, razonSocial: expected.issuerName, condicionIva: expected.issuerCondition, ptoVta: expected.ptoVta },
  } as Awaited<ReturnType<typeof loadInvoiceContext>>);
  vi.mocked(lookupVerifiedRecipientCondition).mockResolvedValue("monotributista");
  const stale = await POST(request({ ...identified, cuit: "20123456786" }, { preview: true }), context());
  expect(stale.status).toBe(409);
  expect(lookupVerifiedRecipientCondition).not.toHaveBeenCalled();
  const response = await POST(request(identified, { preview: true }), context());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ recipientCondition: "monotributista" });
  expect(lookupVerifiedRecipientCondition).toHaveBeenCalledWith({}, identified.cuit);
  vi.mocked(lookupVerifiedRecipientCondition).mockResolvedValue("unresolved");
  expect((await POST(request(identified, { preview: true }), context())).status).toBe(409);
  expect(approveInvoice).not.toHaveBeenCalled();
  expect(inngest.send).not.toHaveBeenCalled();
});

it("blocks approval with a missing or unverified displayed condition and passes the identified check to the workflow", async () => {
  vi.stubEnv("ARCA_ENV", "homologacion");
  expect((await POST(request(identified), context())).status).toBe(409);
  expect((await POST(request(identified, { recipientCondition: "consumidorFinal" }), context())).status).toBe(409);
  expect(approveInvoice).not.toHaveBeenCalled();
  expect((await POST(request(identified, { recipientCondition: "exento" }), context())).status).toBe(200);
  expect(approveInvoice).toHaveBeenCalledWith({}, undefined, id, undefined, { ...expected, ...identified }, "homologacion",
    { expected: "exento", lookup: lookupVerifiedRecipientCondition });
  expect(inngest.send).not.toHaveBeenCalled();
});
