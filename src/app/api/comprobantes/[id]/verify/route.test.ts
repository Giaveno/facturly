import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { clients, comprobantes } from "@/lib/db/schema";
import { buildArcaGateway } from "@/lib/emission/gateway";
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: vi.fn(), isUnauthorizedError: (e: unknown) => e instanceof Error && e.message === "unauthorized" }));
vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/emission/gateway", () => ({ buildArcaGateway: vi.fn(() => ({})) }));
vi.mock("@/lib/emission/comprobante-emission-service", () => ({ verifyComprobante: vi.fn(), ComprobanteEmissionError: class ComprobanteEmissionError extends Error {} }));
import { requireAccountantSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { verifyComprobante, ComprobanteEmissionError } from "@/lib/emission/comprobante-emission-service";
import { POST } from "./route";
const id = "00000000-0000-4000-8000-000000000001";
const empresaId = "00000000-0000-4000-8000-000000000002";
const request = (headers = {}) => new Request(`http://app.test/api/comprobantes/${id}/verify`, { method: "POST", headers: { host: "app.test", "x-empresa-id": empresaId, ...headers } });
const context = { params: Promise.resolve({ id }) };
const db = (rows: unknown[]) => ({ select: () => ({ from: () => ({ where: async () => rows }) }) });
describe("read-only comprobante verification route", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("filters by server environment and company before building a gateway", async () => {
    const handle = await createTestDb();
    try {
      vi.mocked(getDb).mockReturnValue(handle.db as never);
      vi.stubEnv("EMISSIONS_ENABLED", "false");
      const cuit = "20123456786";
      await handle.db.insert(clients).values({ id: empresaId, cuit, razonSocial: "Prueba", ptoVta: 1, condicionIva: "ri" });
      await handle.db.insert(comprobantes).values({
        id, empresaId, ambiente: "produccion", estado: "incierto", emisorCuit: cuit, emisorCondicionIva: "ri",
        cbteTipo: 1, ptoVta: 1, cbteNro: 1, docTipo: 99, docNro: "0", condicionIvaReceptor: 5,
        fecha: "2026-10-29", importeNetoCentavos: 100, importeIvaCentavos: 21, importeExentoCentavos: 0,
        importeTributosCentavos: 0, importeTotalCentavos: 121, idempotencyKey: "verify-production",
      });
      vi.stubEnv("ARCA_ENV", "homologacion");
      expect((await POST(request(), context)).status).toBe(404);
      vi.stubEnv("ARCA_ENV", "production");
      expect((await POST(request({ "x-empresa-id": id }), context)).status).toBe(404);
      expect(buildArcaGateway).not.toHaveBeenCalled();
      vi.mocked(verifyComprobante).mockResolvedValue({ id, estado: "aprobado", emitted: false } as never);
      expect((await POST(request(), context)).status).toBe(200);
      expect(verifyComprobante).toHaveBeenCalledWith(expect.objectContaining({ environment: "production" }), id, empresaId);
      await handle.db.update(comprobantes).set({ ambiente: "homologacion" });
      expect((await POST(request(), context)).status).toBe(404);
      vi.stubEnv("ARCA_ENV", "homologacion");
      expect((await POST(request(), context)).status).toBe(200);
      expect(verifyComprobante).toHaveBeenLastCalledWith(expect.objectContaining({ environment: "homologacion" }), id, empresaId);
      expect(buildArcaGateway).toHaveBeenCalledTimes(2);
    } finally { await handle.close(); }
  });
  beforeEach(() => { vi.clearAllMocks(); vi.mocked(requireAccountantSession).mockResolvedValue(undefined); vi.mocked(getDb).mockReturnValue(db([{ id }]) as never); });
  it("rejects unauthenticated and cross-origin calls before accessing ARCA", async () => {
    vi.mocked(requireAccountantSession).mockRejectedValue(new Error("unauthorized"));
    expect((await POST(request(), context)).status).toBe(401);
    expect((await POST(request({ origin: "https://other.test" }), context)).status).toBe(403);
    expect(verifyComprobante).not.toHaveBeenCalled();
  });
  it("rejects invalid IDs and rows outside the company scope", async () => {
    expect((await POST(request(), { params: Promise.resolve({ id: "bad" }) })).status).toBe(400);
    vi.mocked(getDb).mockReturnValue(db([]) as never);
    expect((await POST(request(), context)).status).toBe(404);
    expect(verifyComprobante).not.toHaveBeenCalled();
  });
  it.each(["aprobado", "rechazado"])("returns persisted %s after exactly one targeted verification", async estado => {
    vi.mocked(verifyComprobante).mockResolvedValue({ id, empresaId, estado } as never);
    const response = await POST(request(), context);
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ id, estado });
    expect(verifyComprobante).toHaveBeenCalledTimes(1);
    expect(verifyComprobante).toHaveBeenCalledWith(expect.anything(), id, empresaId);
  });
  it("preserves the grace error and never exposes raw database errors", async () => {
    vi.mocked(verifyComprobante).mockRejectedValue(new ComprobanteEmissionError("Período de seguridad pendiente"));
    expect((await POST(request(), context)).status).toBe(409);
    vi.mocked(getDb).mockImplementation(() => { throw new Error("SQL PASSWORD=secret"); });
    const response = await POST(request(), context);
    expect(response.status).toBe(502); expect(JSON.stringify(await response.json())).not.toContain("secret");
  });
});
