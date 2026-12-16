import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { UnauthorizedError } from "@/lib/auth/session";
import { createTestDb } from "@/test-support/test-db";
import { clients, comprobantes, emissionRequests, emissionSeriesClaims } from "@/lib/db/schema";
import { certificateAlert, fiscalControl } from "@/lib/emission/fiscal-alerts";
import { previewDebitNote } from "@/lib/emission/debit-note";
import { fiscalDate } from "@/domain/fiscal-date";
import { seriesKey } from "@/lib/emission/series-claim";
import { GET, POST } from "./route";

const seams = vi.hoisted(() => ({ db: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: seams.db }));
vi.mock("@/lib/auth/session", async original => ({ ...await original<typeof import("@/lib/auth/session")>(), requireAccountantSession: seams.session }));
let handle: Awaited<ReturnType<typeof createTestDb>>;
const day = 86400000;
const today = fiscalDate();
const companies = new Map<number, string>();
beforeAll(async () => {
  vi.stubEnv("ARCA_ENV", "production");
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  handle = await createTestDb();
  seams.db.mockReturnValue(handle.db);
  for (const [type, cuit] of [[1, "20123456786"], [6, "30710145764"], [11, "20329642330"]] as const) {
    const condition = type === 11 ? "monotributista" : "ri";
    const [company] = await handle.db.insert(clients).values({ cuit, razonSocial: "Empresa", ptoVta: 2, condicionIva: condition }).returning();
    companies.set(type, company!.id);
    const invoice = { empresaId: company!.id, ambiente: "produccion" as const, emisorCuit: cuit, emisorCondicionIva: company!.condicionIva as "ri" | "monotributista",
      cbteTipo: type, ptoVta: 2, cbteNro: 1, concepto: 2, serviceFrom: today, serviceTo: today, paymentDue: today,
      docTipo: type === 1 ? 80 : 99, docNro: type === 1 ? "30717336905" : "0", condicionIvaReceptor: type === 1 ? 1 : 5,
      fecha: today, importeNetoCentavos: 10000, importeIvaCentavos: type === 11 ? 0 : 2100,
      importeExentoCentavos: 0, importeTributosCentavos: 0, importeTotalCentavos: type === 11 ? 10000 : 12100,
      items: [{ alicuota: type === 11 ? 0 : 21 }], estado: "aprobado" as const, cae: "12345678901234", caeVto: today, idempotencyKey: "fixture" };
    await handle.db.insert(comprobantes).values(invoice);
  }
});
afterAll(async () => { vi.unstubAllEnvs(); await handle?.close(); });

const input = (type: number) => ({ company: companies.get(type), type, point: 2, number: 1, amount: "121,00", reason: "Ajuste", eventDate: today });
function post(body: unknown, origin = "https://app.example.com", environment = "production") {
  return POST(new Request("https://app.example.com/api/control-fiscal", { method: "POST", headers: { origin, host: "app.example.com", "x-fiscal-environment": environment }, body: JSON.stringify(body) }));
}

it("requires an authenticated operator and same origin", async () => {
  seams.session.mockRejectedValueOnce(new UnauthorizedError());
  expect((await GET()).status).toBe(401);
  expect((await post(input(1), "https://other.example.com")).status).toBe(403);
  expect((await post(input(1), undefined, "homologacion")).status).toBe(409);
});

it.each([1, 6, 11])("previews an additional amount against type %i without reservation or write", async type => {
  const response = await post(input(type));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ type: type + 1, simulationOnly: true, net: type === 11 ? 12100 : 10000,
    iva: type === 11 ? 0 : 2100, total: 12100, serviceFrom: today, paymentDue: today });
  expect(await handle.db.select().from(comprobantes)).toHaveLength(3);
  expect(await handle.db.select().from(emissionRequests)).toEqual([]);
  expect(await handle.db.select().from(emissionSeriesClaims)).toEqual([]);
});

it("rejects mismatched scopes, extra instructions, invalid amounts and dates", async () => {
  for (const patch of [{ company: companies.get(6) }, { point: 1 }, { type: 2 }, { amount: "0" }, { amount: "1.123" },
    { eventDate: "2026-02-30" }, { eventDate: fiscalDate(new Date(Date.now() - 16 * day)) }, { emit: true }]) {
    expect((await post({ ...input(1), ...patch })).status).toBe(422);
  }
  await expect(previewDebitNote(handle.db, "homologacion", input(1))).rejects.toThrow("aprobada");
});

it("changes certificate severity at 30 days, 7 days and the actual expiry instant", () => {
  const now = Date.now();
  const check = (days: number) => certificateAlert({ notBefore: new Date(now - day).toISOString(), notAfter: new Date(now + days * day).toISOString() }, now);
  expect(check(31)).toBeNull();
  expect(check(30)?.severity).toBe("warning");
  expect(check(7)?.severity).toBe("critical");
  expect(check(0)?.code).toBe("expired");
  expect(certificateAlert({ notBefore: "bad", notAfter: "bad" }, now)?.code).toBe("invalid");
  expect(certificateAlert({ notBefore: new Date(now + day).toISOString(), notAfter: new Date(now + day * 2).toISOString() }, now)?.code).toBe("future");
});

it("filters failures and unresolved reservations by environment without exposing diagnostics", async () => {
  const { db } = handle;
  const [invoice] = await db.select().from(comprobantes);
  for (const [i, estado] of (["incierto", "pendiente", "rechazado"] as const).entries()) {
    await db.insert(comprobantes).values({ ...invoice!, id: randomUUID(), idempotencyKey: estado, estado, cbteNro: i + 2,
      updatedAt: new Date(Date.now() - 700000), errores: "private fixture", cae: null, caeVto: null });
  }
  await db.insert(emissionRequests).values({ id: randomUUID(), scope: "test", confirmedEnvironment: "production", invoiceIds: [], failedAt: new Date() });
  await db.insert(emissionSeriesClaims).values({ seriesKey: seriesKey("production", "20123456786", 2, 2), uncertain: true, leaseExpiresAtMs: 0 });
  const response = await GET();
  expect(response.headers.get("cache-control")).toContain("no-store");
  const data: Awaited<ReturnType<typeof fiscalControl>> = await response.json();
  expect(data.alerts.map(a => a.code)).toEqual(["missing", "uncertain", "stalled", "blocked", "rejected", "failed"]);
  expect(JSON.stringify(data)).not.toContain("private fixture");
  expect((await fiscalControl(db, "homologacion")).alerts.map(a => a.code)).toEqual(["missing"]);
});
