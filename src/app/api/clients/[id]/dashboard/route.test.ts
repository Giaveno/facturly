import { beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/auth/session", async original => ({ ...await original<typeof import("@/lib/auth/session")>(), requireAccountantSession: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: vi.fn(() => ({})) }));
vi.mock("@/lib/dashboard/service", () => ({ getClientDashboard: vi.fn() }));
import { requireAccountantSession, UnauthorizedError } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getClientDashboard } from "@/lib/dashboard/service";
import { GET } from "./route";
const id = "11111111-1111-4111-8111-111111111111";
const context = { params: Promise.resolve({ id }) };
beforeEach(() => { vi.clearAllMocks(); vi.mocked(requireAccountantSession).mockResolvedValue(); });
it("requires auth and rejects cross-origin before DB", async () => {
  const forbidden = await GET(new Request("https://app.example.com", { headers: { host: "app.example.com", origin: "https://evil.example.com" } }), context);
  expect(forbidden.status).toBe(403); expect(await forbidden.json()).toEqual({ error: "Solicitud de otro origen rechazada." });
  vi.mocked(requireAccountantSession).mockRejectedValue(new UnauthorizedError());
  const unauthorized = await GET(new Request("https://app.example.com"), context);
  expect(unauthorized.status).toBe(401); expect(await unauthorized.json()).toEqual({ error: "Se requiere una sesión autenticada." }); expect(getDb).not.toHaveBeenCalled();
});
it("maps missing schema to setup-required without writes or exception text", async () => {
  vi.mocked(getClientDashboard).mockResolvedValue({ status: "setup-required" });
  const response = await GET(new Request("https://app.example.com"), context);
  expect(response.status).toBe(503); expect(await response.json()).toEqual({ status: "setup-required" }); expect(response.headers.get("cache-control")).toBe("no-store");
  expect(getClientDashboard).toHaveBeenCalledWith({}, id);
  const invalid = await GET(new Request("https://app.example.com"), { params: Promise.resolve({ id: "invalid" }) });
  expect(invalid.status).toBe(400); expect(await invalid.json()).toEqual({ error: "El identificador del cliente no es válido." });
  vi.mocked(getClientDashboard).mockRejectedValueOnce(new Error("synthetic failure"));
  const unavailable = await GET(new Request("https://app.example.com"), context);
  expect(unavailable.status).toBe(503); expect(await unavailable.json()).toEqual({ status: "unavailable", error: "No se pudo cargar el historial." });
});
