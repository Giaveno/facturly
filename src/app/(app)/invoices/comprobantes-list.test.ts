import { describe, expect, it, vi } from "vitest";
import ComprobantesList, { canAnnulComprobante, VerificationAction, KnownArcaCause, rowsForIssuer, issueCreditNote } from "./comprobantes-list";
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

describe("issuer document filters", () => {
  it.each([200, 202, 403])("resets the filter and reloads only on accepted credit notes (%s)", async status => {
    const setFilter = vi.fn();
    const reloadList = vi.fn();
    const setError = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
    try {
      await issueCreditNote("invoice-id", "issuer", { setFilter, reloadList, setError });
      if (status === 403) {
        expect(setFilter).not.toHaveBeenCalled();
        expect(reloadList).not.toHaveBeenCalled();
        expect(setError).toHaveBeenLastCalledWith("No se pudo emitir la nota de crédito.");
      } else {
        expect(setFilter).toHaveBeenCalledWith("all");
        expect(reloadList).toHaveBeenCalledOnce();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  function renderFilter(filter: string, types: number[]) {
    const rows = types.map(cbteTipo => ({ empresaId: "b", id: String(cbteTipo), estado: "aprobado", cbteTipo, cbteNro: 42 }));
    for (const value of [[{ id: "b", razonSocial: "Empresa B" }], "b", "ready", rows, false, "", 0, null, filter]) {
      vi.mocked(useState).mockReturnValueOnce([value, vi.fn()]);
    }
    return renderToStaticMarkup(createElement(ComprobantesList));
  }

  it.each([
    ["all", "Todos", [1, 2, 3, 6, 7, 8, 11, 12, 13, 99]],
    ["invoice", "Facturas", [1, 6, 11]],
    ["credit", "Notas de crédito", [3, 8, 13]],
    ["debit", "Notas de débito", [2, 7, 12]],
  ] as const)("shows only %s rows and marks the active filter", (filter, label, expected) => {
    const html = renderFilter(filter, [1, 2, 3, 6, 7, 8, 11, 12, 13, 99]);
    expect(html).toContain(`aria-pressed="true">${label}</button>`);
    expect(Array.from(html.matchAll(/>(\d+) \/ 42</g), match => Number(match[1]))).toEqual(expected);
  });

  it("keeps filters available when there are no matches", () => {
    const html = renderFilter("credit", [1]);
    expect(html).toContain("No hay comprobantes de este tipo");
    expect(html).toContain("Todos</button>");
    expect(html).not.toContain("<table");
  });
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
    expect(html).toContain("Desplazá la tabla");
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
