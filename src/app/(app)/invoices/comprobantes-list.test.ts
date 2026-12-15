import { describe, expect, it, vi } from "vitest";
import ComprobantesList, { canAnnulComprobante, VerificationAction, KnownArcaCause, rowsForIssuer } from "./comprobantes-list";
import { createElement, useState } from "react";

vi.mock("react", async importOriginal => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useState: vi.fn(actual.useState) };
});
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("@/components/ui/app-select", () => ({ AppSelect: () => null }));
// Keep the report's independent hooks out of the list's mocked state sequence.
vi.mock("../report-download", () => ({ MonthlyReport: () => null }));

it("does not admit another issuer's rows or a malformed response", () => {
  const own = { id: "own", empresaId: "b", estado: "aprobado" };
  const other = { id: "old", empresaId: "a", estado: "aprobado" };
  expect(rowsForIssuer({ comprobantes: [other, own, null] }, "b")).toEqual([own]);
  expect(() => rowsForIssuer({}, "b")).toThrow();
});

it.each([false, true])("withholds invoice actions when the selected issuer has no loaded result (failed: %s)", failed => {
  vi.mocked(useState)
    .mockReturnValueOnce([[{ id: "b", razonSocial: "Empresa B" }], vi.fn()])
    .mockReturnValueOnce(["b", vi.fn()])
    .mockReturnValueOnce(["ready", vi.fn()])
    .mockReturnValueOnce([null, vi.fn()])
    .mockReturnValueOnce([failed, vi.fn()]);
  const html = renderToStaticMarkup(createElement(ComprobantesList));
  expect(html).toContain(failed ? "No se pudo cargar el listado" : "Cargando comprobantes");
  expect(html).not.toMatch(/Descargar PDF|Nota de crédito|no tiene comprobantes/);
});

describe("comprobante annulment action eligibility", () => {
  it("preserves loaded synthetic row identities, fiscal eligibility and encoded documentation destinations", () => {
    const rows = [
      { id: "approved", empresaId: "company /?", estado: "aprobado", cbteTipo: 11, cbteNro: 42, cae: "12345678901234", caeVto: "2026-12-31" },
      { id: "without-cae", empresaId: "company /?", estado: "aprobado", cbteTipo: 1 },
      { id: "uncertain", empresaId: "company /?", estado: "incierto", cbteTipo: 6, cae: "not-authorized", errores: "Tiempo de espera agotado" },
      { id: "credit-note", empresaId: "company /?", estado: "aprobado", cbteTipo: 3, cae: "98765432101234" },
    ];
    vi.mocked(useState)
      .mockReturnValueOnce([[{ id: "company /?", razonSocial: "Empresa sintética" }], vi.fn()])
      .mockReturnValueOnce(["company /?", vi.fn()])
      .mockReturnValueOnce(["ready", vi.fn()])
      .mockReturnValueOnce([rows, vi.fn()])
      .mockReturnValueOnce([false, vi.fn()])
      .mockReturnValueOnce(["", vi.fn()])
      .mockReturnValueOnce([0, vi.fn()])
      .mockReturnValueOnce([null, vi.fn()]);
    const html = renderToStaticMarkup(createElement(ComprobantesList, {
      originalTickets: { approved: "ticket /?" },
      originalBatches: { approved: { id: "batch /?", name: "Lote sintético" } },
    }));
    const cells = (html.split("<tbody>")[1] ?? "").split("<tr>").slice(1);
    expect(html).toContain('role="region" aria-label="Comprobantes de la empresa emisora" tabindex="0"');
    expect(html.match(/scope="col"/g)).toHaveLength(7);
    expect(cells).toHaveLength(4);
    expect(cells[0]).toContain(">Aprobado</span>");
    expect(cells[0]).toContain("11 / 42");
    expect(cells[0]).toContain("12345678901234");
    expect(cells[0]).toContain("2026-12-31");
    expect(cells[0]).toContain('href="/api/comprobantes/approved/pdf?empresaId=company%20%2F%3F"');
    expect(cells[0]).toContain('href="/review?ticket=ticket%20%2F%3F"');
    expect(cells[0]).toContain('href="/review?batch=batch%20%2F%3F"');
    expect(cells[0]).toContain("Lote sintético");
    expect(cells[0]).toContain("Anular / Nota de crédito");
    expect(cells[0]).not.toContain("Verificar en ARCA");
    expect(cells[1]).not.toMatch(/Descargar PDF|Anular|Verificar en ARCA/);
    expect(cells[2]).toContain(">Incierto</span>");
    expect(cells[2]).toContain("Tiempo de espera agotado");
    expect(cells[2]).toContain("Verificar en ARCA");
    expect(cells[2]).not.toMatch(/Descargar PDF|Anular/);
    expect(cells[3]).toContain("Descargar PDF");
    expect(cells[3]).not.toMatch(/Anular|Verificar en ARCA/);
    expect(html).not.toMatch(/Pendientes de emitir|Histórico ARCA|Emitir seleccionados/);
  });
  it("gives verification a scoped neutral action and announces loading without changing eligibility", () => {
    const html = renderToStaticMarkup(createElement(VerificationAction, { estado: "incierto", disabled: true, verifying: true, onVerify() {} }));
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/class="[^"]*action/);
    expect(html).toContain('disabled=""');
    expect(html).toContain("Verificando...");
  });
  it("shows the known cause and read-only verification only for uncertain rows", () => {
    const action = (estado: string) => renderToStaticMarkup(createElement(VerificationAction, { estado, disabled: false, verifying: false, onVerify() {} }));
    expect(action("incierto")).toContain("Verificar en ARCA");
    expect(action("aprobado")).toBe("");
    expect(action("rechazado")).toBe("");
    expect(renderToStaticMarkup(createElement(KnownArcaCause, { estado: "incierto", errores: "Tiempo de espera agotado" }))).toContain("Tiempo de espera agotado");
    expect(renderToStaticMarkup(createElement(VerificationAction, { estado: "incierto", disabled: true, verifying: true, onVerify() {} }))).toContain('disabled=""');
  });
  it.each([1, 6, 11])("allows approved invoice type %s with CAE", (cbteTipo) => {
    expect(canAnnulComprobante({ estado: "aprobado", cbteTipo, cae: "CAE" })).toBe(true);
  });
  it.each([3, 8, 13, 99])("hides the action for non-invoice type %s", (cbteTipo) => {
    expect(canAnnulComprobante({ estado: "aprobado", cbteTipo, cae: "CAE" })).toBe(false);
  });
  it("hides the action unless the invoice is approved and CAE-backed", () => {
    expect(canAnnulComprobante({ estado: "pendiente", cbteTipo: 1, cae: "CAE" })).toBe(false);
    expect(canAnnulComprobante({ estado: "aprobado", cbteTipo: 1, cae: null })).toBe(false);
  });
});
