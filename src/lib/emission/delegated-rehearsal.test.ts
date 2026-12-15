import { mkdir, writeFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { expect, it, vi } from "vitest";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { readEmissionsEnabled } from "@/adapters/arca/emissions";
import { validateComprobante } from "@/domain/comprobantes";
import { fiscalDate } from "@/domain/fiscal-date";
import { decodeQrPayload, QR_BASE_URL } from "@/domain/qr";
import { clients, comprobantes, delegations, emissionRequests } from "@/lib/db/schema";
import { previewInvoiceImport, confirmInvoiceImport } from "@/lib/invoice-import/service";
import { invoiceImportHttp } from "@/lib/invoice-import/http";
import { generateInvoiceTemplate } from "@/lib/invoice-import/template";
import { approveInvoice } from "@/lib/review/workflow";
import { buildComprobantePdfModel, renderInvoicePdf } from "@/pdf/render";
import { createTestDb } from "@/test-support/test-db";
import { comprobanteToFecaReq } from "./comprobante-emission-service";
import { requireRepresentedIssuer } from "./production-issuer";
import { emitReviewedInvoice, reviewEmissionInput } from "./review-emission-service";
import { seriesKey } from "./series-claim";

const lookup = vi.hoisted(() => vi.fn());
const getDb = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/client", () => ({ getDb }));
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: async () => {}, isUnauthorizedError: () => false }));
vi.mock("@/lib/credentials/service", () => ({ getCredentialInfo: async () => ({ fingerprint: "fixture", cuit: "30710145764" }) }));
vi.mock("@/lib/padron/lookup", () => ({ createPadronLookup: () => lookup }));

it("previews a mixed C workbook and rehearses a single delegated service without dispatch", async () => {
  expect(readEmissionsEnabled()).toBe(false);
  const { db, close } = await createTestDb();
  try {
    const gateway = new ArcaGatewayFake();
    const cuit = "20329642330";
    const [company] = await db.insert(clients).values({
      cuit, razonSocial: "SIMULACION - Empresa ficticia", condicionIva: "monotributista", ptoVta: 2,
    }).returning();
    const clientId = company!.id;
    await db.insert(delegations).values({ clientId, cuit });
    const issuer = await requireRepresentedIssuer(db, "30710145764", { clientId });
    expect(seriesKey("production", cuit, 2, 11)).not.toBe(seriesKey("homologacion", cuit, 2, 11));
    const date = fiscalDate();
    const from = date.slice(0, 7) + "-01";
    const service = ["SIM-C-001", date, "Consumidor final", "", "", "SIMULACION - Servicio mensual",
      2, 1, "15000", "15000", "", from, date, date];
    const rows = [service,
      ["SIM-C-002", date, "Identificado", "Exenta", "30717336905", "SIMULACION - Servicio", 2, 2, "3500", "7000", "", from, date, date],
      ["SIM-C-003", date, "Identificado", "Inscripta", "20123456786", "SIMULACION - Servicio", 2, 1, "8000", "8000", "", from, date, date],
    ];
    lookup.mockImplementation(async (id: string) => ({ reason: "explicit_tax", condition: await gateway.getIvaCondition("", id) }));
    const input = { clientId, fileName: "ensayo.xlsx", environment: "production" as const };
    const preview = await previewInvoiceImport(db, { ...input, bytes: generateInvoiceTemplate(rows) });
    expect(preview.errors).toEqual([]);
    expect(preview.dateIssues).toEqual([]);
    expect(preview.expectedConditions).toMatchObject({ "30717336905": "exento", "20123456786": "ri" });
    expect(preview.simulation).toMatchObject({
      groups: { C: { count: 3 } }, ready: { total: 3000000, net: 3000000, iva: 0 }, problems: [],
    });
    const single = { ...input, bytes: generateInvoiceTemplate([service]) };
    getDb.mockReturnValue(db);
    vi.stubEnv("ARCA_ENV", "production");
    const upload = (mode: "preview" | "confirm", binding?: string) => {
      const form = new FormData();
      form.append("file", new Blob([Buffer.from(single.bytes)]), single.fileName);
      if (binding) {
        form.append("binding", binding);
        form.append("confirmed", "true");
      }
      return invoiceImportHttp(new Request("https://app.example.com/api/invoice-import/" + mode + "?clientId=" + clientId, {
        method: "POST", headers: { host: "app.example.com", origin: "https://app.example.com" }, body: form,
      }), mode);
    };
    const response = await upload("preview");
    expect(response.status).toBe(200);
    const { binding } = await response.json();
    await db.update(delegations).set({ enabled: false });
    expect((await upload("preview")).status).toBe(409);
    expect((await upload("confirm", binding)).status).toBe(409);
    await db.update(delegations).set({ enabled: true });
    const staged = await confirmInvoiceImport(db, { ...single, binding }, { gateway: () => gateway });
    const id = staged.pilotInvoiceId!;
    expect(id).toBeTruthy();
    vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", id);
    await approveInvoice(db, gateway, id, () => new Date(), undefined, "production");
    const env = { ARCA_ENV: "production", EMISSIONS_ENABLED: "false", ARCA_PRODUCTION_PILOT_INVOICE_ID: id };
    const deps = { db, gateway, env };
    await expect(emitReviewedInvoice(deps, id)).rejects.toMatchObject({ code: "EMISSIONS_DISABLED" });
    const data = await reviewEmissionInput(deps, id);
    const draft = validateComprobante({ ...data, ambiente: "produccion", estado: "borrador" });
    const request = comprobanteToFecaReq({ ...draft, cbteNro: 1, serviceFrom: draft.serviceFrom ?? null,
      serviceTo: draft.serviceTo ?? null, paymentDue: draft.paymentDue ?? null });
    expect(request).toMatchObject({ cuit: issuer.issuerCuit, ptoVta: issuer.ptoVta, cbteTipo: 11,
      concepto: 2, serviceFrom: from, serviceTo: date, paymentDue: date, importeTotal: 1500000, importeIva: 0 });
    // Only the concrete in-memory adapter receives this synthetic sequence.
    await gateway.issueInvoice(request);
    const cbteNro = await gateway.ultimoAutorizado(cuit, 2, 11) + 1;
    const result = await gateway.issueInvoice({ ...request, cbteNro });
    expect(await gateway.issueInvoice({ ...request, cbteNro })).toEqual(result);
    expect(await gateway.ultimoAutorizado(cuit, 2, 11)).toBe(2);
    if (draft.cbteTipo !== 11) throw new Error("Expected Factura C");
    const model = buildComprobantePdfModel({
      ...draft, cbteTipo: draft.cbteTipo, empresaId: clientId,
      environment: "homologacion", issuerCuit: cuit, issuerName: company!.razonSocial,
      receptorRazonSocial: "Consumidor final", cbteNro, cae: result.cae, caeVto: result.caeFchVto,
    });
    expect(model.lines).toContainEqual({ label: "Número", value: "00002-00000002" });
    expect(decodeQrPayload(model.qrUrl.slice(QR_BASE_URL.length))).toMatchObject({
      cuit: Number(cuit), ptoVta: 2, tipoCmp: 11, nroCmp: 2, importe: 15000,
    });
    const pdf = await renderInvoicePdf({ ...model, qrUrl: "SIMULACION SIN VALIDEZ FISCAL",
      lines: model.lines.map(line => line.label.startsWith("CAE") ? { ...line, value: "NO EMITIDO" } : line) });
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    expect(await db.select().from(comprobantes)).toEqual([]);
    expect(await db.select().from(emissionRequests)).toEqual([]);
    if (process.env.FACTURLY_EXPORT_REHEARSAL === "1") {
      const dir = "test-results/ensayo-factura-c";
      await mkdir(dir, { recursive: true });
      await writeFile(dir + "/servicio.xlsx", single.bytes);
      await writeFile(dir + "/simulacion.pdf", pdf);
    }
  } finally {
    getDb.mockReset();
    vi.unstubAllEnvs();
    await close();
  }
});
