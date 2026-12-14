import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { filterCompanies, formatCompanyCuit, companyInitials } from "./company-presentation";
import CompaniesList from "./companies-list";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const companies = [
  { id: "second", razonSocial: "Árbol Servicios SA", cuit: "30710145764", ptoVta: 99998, condicionIva: "ri", delegationEnabled: true },
  { id: "first", razonSocial: "Otra empresa", cuit: "20-12345678-9", ptoVta: 1, condicionIva: "exento", delegationEnabled: false },
];

describe("company list presentation", () => {
  it("searches the full loaded list by case-insensitive name and CUIT with spaces or punctuation without changing order or input", () => {
    const before = JSON.stringify(companies);
    expect(filterCompanies(companies, "  ÁRBOL servicios ")).toEqual([companies[0]]);
    expect(filterCompanies(companies, "30 - 71014576 - 4")).toEqual([companies[0]]);
    expect(filterCompanies(companies, "20 12345678 9")).toEqual([companies[1]]);
    expect(filterCompanies(companies, "empresa")).toEqual([companies[1]]);
    expect(filterCompanies(companies, "   ")).toEqual(companies);
    expect(filterCompanies(companies, "---")).toEqual([]);
    expect(filterCompanies(companies, "missing")).toEqual([]);
    expect(JSON.stringify(companies)).toBe(before);
  });

  it("formats CUIT and initials without inventing missing fiscal data", () => {
    expect(formatCompanyCuit("30710145764")).toBe("30-71014576-4");
    expect(formatCompanyCuit("20 12345678 9")).toBe("20-12345678-9");
    expect(formatCompanyCuit("unknown")).toBe("unknown");
    expect(companyInitials("  Árbol Servicios SA ")).toBe("ÁS");
    expect(companyInitials("Empresa")).toBe("E");
    expect(companyInitials(" ")).toBe("");
  });

  it("shows searchable real cards, local delegation, fiscal fields and existing entrypoints without unsupported counters", () => {
    const html = renderToStaticMarkup(React.createElement(CompaniesList, { companies, fingerprint: null, queryEnabled: false }));
    for (const text of ["Buscar por razón social o CUIT", "2 de 2 empresas", "ÁS", "30-71014576-4", "99998", "0001", "Responsable inscripto", "Exento", "Delegación registrada", "Sin delegación", "Administrar empresa", "Editar", "Desactivar delegación", "Registrar delegación"]) expect(html).toContain(text);
    expect(html).toContain('href="/clients/second"');
    expect(html).toContain('href="/clients/second#history-import"');
    expect(html.indexOf("Árbol Servicios SA")).toBeLessThan(html.indexOf("Otra empresa"));
    expect(html).not.toContain("por emitir");
    expect(html).not.toContain("Autorizada");
  });

  it("distinguishes an empty catalog from a filtered result with recovery and an honest count", () => {
    const empty = renderToStaticMarkup(React.createElement(CompaniesList, { companies: [], fingerprint: null, queryEnabled: false }));
    expect(empty).toContain("Todavía no hay empresas registradas.");
    expect(empty).toContain('href="#new-company"');
    expect(empty).not.toContain("No encontramos empresas");
    const filtered = renderToStaticMarkup(React.createElement(CompaniesList, { companies, fingerprint: null, queryEnabled: false, initialQuery: "missing" }));
    expect(filtered).toContain("0 de 2 empresas");
    expect(filtered).toContain("No encontramos empresas");
    expect(filtered).toContain('value="missing"');
    expect(filtered).toContain("Limpiar búsqueda");
    expect(filtered).not.toContain("client-card\"");
  });
});
