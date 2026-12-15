import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PilotCheck } from "@/app/(app)/invoice-import/pilot-check";
import { fiscalDate } from "@/domain/fiscal-date";
import { clients, comprobantes, delegations, emissionRequests, invoiceImportReceipts, invoices } from "@/lib/db/schema";
import { createTestDb } from "@/test-support/test-db";
import { POST as preview } from "@/app/api/invoice-import/preview/route";
import { POST as confirm } from "@/app/api/invoice-import/confirm/route";
import { generateInvoiceTemplate } from "./template";
import type { PilotPreview } from "./pilot-rehearsal";

const seams = vi.hoisted(() => ({ db: vi.fn(), lookup: vi.fn(), gateway: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: seams.db }));
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: async () => {}, isUnauthorizedError: () => false }));
vi.mock("@/lib/emission/gateway", () => ({ buildArcaGateway: seams.gateway }));
vi.mock("@/lib/credentials/service", () => ({ getCredentialInfo: async () => ({ fingerprint: "fixture", cuit: "30717336905" }) }));
vi.mock("@/lib/padron/lookup", () => ({ createPadronLookup: () => seams.lookup }));

let handle: Awaited<ReturnType<typeof createTestDb>>;
let ri: string, mono: string;
beforeAll(async () => {
  vi.stubEnv("ARCA_ENV", "production");
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  handle = await createTestDb();
  seams.db.mockReturnValue(handle.db);
  const issuers = await handle.db.insert(clients).values([
    { razonSocial: "Synthetic RI", cuit: "30710145764", condicionIva: "ri", ptoVta: 3 },
    { razonSocial: "Synthetic C", cuit: "20123456786", condicionIva: "monotributista", ptoVta: 4 },
  ]).returning();
  ri = issuers[0]!.id;
  mono = issuers[1]!.id;
  await handle.db.insert(delegations).values(issuers.map(({ id, cuit }) => ({ clientId: id, cuit })));
});
afterAll(async () => { vi.unstubAllEnvs(); await handle?.close(); });

function file(prices: string[], mixed = false) {
  const rows = prices.map((price, i) => {
    const identified = mixed && i === 0;
    return ["test-" + i, fiscalDate(), identified ? "Identificado" : "Consumidor final",
      identified ? "Synthetic" : "", identified ? "20329642330" : "", "Item", 1, 1, price, price, mixed ? 21 : ""];
  });
  return new File([Buffer.from(generateInvoiceTemplate(rows))], "synthetic.xlsx");
}
function request(id: string, workbook: File, check?: unknown, exclude?: number) {
  const body = new FormData();
  body.set("file", workbook);
  if (check) body.set("pilotCheck", JSON.stringify(check));
  if (exclude) body.set("selection", JSON.stringify({ version: 1, excludedRows: [exclude] }));
  return new Request("https://app.example.com/api/invoice-import/preview?clientId=" + id, {
    method: "POST", headers: { host: "app.example.com", origin: "https://app.example.com" }, body,
  });
}
async function read(id: string, workbook: File): Promise<PilotPreview> {
  const response = await preview(request(id, workbook));
  expect(response.status).toBe(200);
  return (await response.json()).pilot;
}
function confirmation(pilot: PilotPreview) {
  const { binding, issuerCuit, pointOfSale, count, totalCents, environment } = pilot;
  return { binding, issuerCuit, pointOfSale, count, totalCents, environment,
    checkedIssuer: true, checkedSales: true, simulationOnly: true };
}
function ui(pilot: PilotPreview, workbook: File) {
  return renderToStaticMarkup(createElement(PilotCheck, { pilot, file: workbook, clientId: mono,
    overrides: { version: 1, rows: [] }, selection: { version: 1, excludedRows: [] } }));
}

it("allows exactly 10 invoices, 100000 per invoice and 500000 in total only as a dry run", async () => {
  const workbook = file(["100000", "40000", ...Array(8).fill("45000")]);
  const pilot = await read(mono, workbook);
  expect(pilot).toMatchObject({ count: 10, totalCents: 50000000, groups: { C: { count: 10 } }, reasons: [] });
  const html = ui(pilot, workbook);
  expect(html).toContain("Validar ensayo sin emitir");
  expect(html.match(/type="checkbox"/g)).toHaveLength(2);
  expect(html).toMatch(/<button[^>]*disabled/);
  const payload = confirmation(pilot);
  expect(await (await preview(request(mono, workbook, payload))).json()).toEqual({ verified: true, simulationOnly: true });
  expect((await confirm(request(mono, workbook, payload))).status).toBe(400);
  for (const patch of [{ checkedIssuer: false }, { checkedSales: false }, { simulationOnly: false }, { count: 9 },
    { totalCents: 49999999 }, { issuerCuit: "30710145764" }, { pointOfSale: 5 }, { environment: "homologacion" }, { binding: null }]) {
    expect((await preview(request(mono, workbook, { ...payload, ...patch }))).status).toBe(409);
  }
  expect((await preview(request(mono, workbook, payload, 3))).status).toBe(409);
  expect((await preview(request(mono, file(["50000"]), payload))).status).toBe(409);
});
it.each([
  [Array(11).fill("1"), "cantidad"],
  [["100000.01"], "individual"],
  [[...Array(5).fill("100000"), "0.01"], "por lote"],
] as const)("blocks an excess for %s", async (values, reason) => {
  const workbook = file([...values]);
  const pilot = await read(mono, workbook);
  expect(pilot.binding).toBeNull();
  expect(pilot.reasons.join(" ")).toContain(reason);
  expect(ui(pilot, workbook)).not.toContain("Validar ensayo sin emitir");
  expect((await preview(request(mono, workbook, confirmation(pilot)))).status).toBe(409);
});
it("checks fresh recipient evidence even when A/B counts and total are unchanged, with zero writes", async () => {
  seams.lookup.mockResolvedValue({ condition: "ri", reason: "explicit_tax", razonSocial: "Synthetic" });
  const workbook = file(["121", "242"], true);
  const pilot = await read(ri, workbook);
  expect(pilot.groups).toMatchObject({ A: { count: 1 }, B: { count: 1 } });
  const payload = confirmation(pilot);
  expect((await preview(request(ri, workbook, payload))).status).toBe(200);
  seams.lookup.mockResolvedValue({ condition: "monotributista", reason: "explicit_tax", razonSocial: "Synthetic" });
  expect((await preview(request(ri, workbook, payload))).status).toBe(409);
  seams.lookup.mockResolvedValue({ condition: "ri", reason: "explicit_tax", razonSocial: "Other" });
  expect((await read(ri, workbook)).binding).toBeNull();
  seams.lookup.mockRejectedValue(new Error("offline"));
  expect((await read(ri, workbook)).binding).toBeNull();
  expect(seams.gateway).not.toHaveBeenCalled();
  for (const table of [invoiceImportReceipts, invoices, emissionRequests, comprobantes]) {
    expect(await handle.db.select().from(table)).toEqual([]);
  }
});
