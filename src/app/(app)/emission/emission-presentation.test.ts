import { readFileSync } from "node:fs";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const configuration = vi.hoisted(() => ({
  environment: "homologacion",
  getDb: vi.fn(() => ({})),
  listClients: vi.fn(async () => []),
}));
vi.mock("@/lib/db/client", () => ({ getDb: configuration.getDb }));
vi.mock("@/lib/clients/clients", () => ({ listClients: configuration.listClients }));
vi.mock("@/lib/invoices/read-model", () => { throw new Error("Emission presentation must not load invoice data"); });
vi.mock("@/lib/emission/environment", () => ({ resolveArcaEnvironment: () => configuration.environment }));

import EmissionForm from "./emission-form";
import Page from "./page";

vi.stubGlobal("React", React);
const fetchGuard = vi.fn(() => { throw new Error("Emission presentation must not submit or fetch"); });
vi.stubGlobal("fetch", fetchGuard);

const companies = [{ id: "company-1", razonSocial: "Empresa con un nombre extenso para emisión", cuit: "20123456786" }];

function renderForm(withCompanies: boolean) {
  return renderToStaticMarkup(createElement(EmissionForm, { environment: "homologacion", companies: withCompanies ? companies : [] }));
}

const css = readFileSync(new URL("./emission-form.module.css", import.meta.url), "utf8");

function rule(selector: string) {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start + selector.length + 2, css.indexOf("}", start));
}

describe("source-derived manual form CSS contract (not computed layout)", () => {
  it("applies the original heading and single-card geometry", () => {
    expect(rule(".page .heading")).toContain("margin-bottom: 27px");
    for (const declaration of ["font-size: 28px", "font-weight: 750", "letter-spacing: -1.1px", "line-height: 1.35"]) expect(rule(".page .heading h1")).toContain(declaration);
    for (const declaration of ["font-size: 12px", "margin-top: 7px", "line-height: 1.7"]) expect(rule('.heading :global(.lede)')).toContain(declaration);
    for (const declaration of ["padding: 0", "gap: 0", "grid-template-columns: minmax(0, 1fr)", "border-radius: 11px", "background: var(--surface)", "border: 1px solid var(--border)", "box-shadow: var(--shadow)"]) expect(rule(".page .form")).toContain(declaration);
    expect(rule(".form .section")).toContain("padding: 23px");
    for (const declaration of ["font-size: 10px", "font-weight: 650", "letter-spacing: .7px", "margin: 0 0 18px", "color: #877c87"]) expect(rule(".section legend")).toContain(declaration);
    expect(rule(".footer")).toContain("padding: 20px 23px");
    expect(css).not.toMatch(/310px|min-width: 1250px|repeat\([34],/);
  });

  it("keeps two fitting columns, full-width description and final neutral/red tokens", () => {
    for (const declaration of ["grid-template-columns: repeat(2, minmax(0, 1fr))", "gap: 18px"]) expect(rule(".fields, .itemFields")).toContain(declaration);
    expect(rule(".description")).toContain("grid-column: 1 / -1");
    for (const declaration of ["font-size: 11px", "color: #655b65", "overflow-wrap: anywhere"]) expect(rule(".form label")).toContain(declaration);
    const controls = rule('.form input:not([type=checkbox]):not([type=file]), .form :global(.app-select-trigger)');
    for (const declaration of ["min-height: 39px", "font-size: 12px", "padding: 10px 12px", "border-radius: 6px", "color: #342c34", "max-width: 100%", "min-width: 0"]) expect(controls).toContain(declaration);
    expect(rule('.footer button[type=submit]')).toContain("background: #e30b21");
    expect(rule('.footer button[type=submit]:not(:disabled):hover')).toContain("background: #c7071d");
  });

  it("retains visible focus, wrapping and usable narrow controls without hiding fields", () => {
    expect(rule('.form input:focus-visible, .form :global(.app-select-trigger):focus-visible, .footer button:focus-visible')).toContain("outline: 3px solid #86bad8");
    expect(rule('.form :global(.app-select-trigger) > span')).toContain("white-space: normal");
    expect(rule('.form :global(.app-select-trigger) > span')).toContain("overflow-wrap: anywhere");
    expect(rule(".footer .feedback")).toContain("overflow-wrap: anywhere");
    expect(rule('.heading :global(.homologation-banner)')).toContain("overflow-wrap: anywhere");
    expect(css).toContain("@media (max-width: 1050px)");
    const mobile = css.slice(css.indexOf("@media (max-width: 760px)"));
    for (const declaration of ["font-size: 24px", "margin-bottom: 22px", "padding: 20px", "padding: 17px", "flex-wrap: wrap", "gap: 15px"]) expect(mobile).toContain(declaration);
    expect(mobile.split("@container")[0]).not.toContain("grid-template-columns");
    expect(css).toContain("container-type: inline-size");
    expect(css).toContain("@container (max-width: 380px)");
    expect(css).not.toMatch(/display:\s*none|overflow:\s*hidden|outline:\s*(none|0)/);
  });
});

describe("emission presentation server markup (not browser layout verification)", () => {
  it.each([true, false])("groups the initial form into three named fieldsets, companies: %s", (withCompanies) => {
    const html = renderForm(withCompanies);
    expect(html).toContain('aria-label="Formulario de emisión"');
    expect(html.match(/<form\b/g)).toHaveLength(1);
    expect(html.match(/<fieldset\b/g)).toHaveLength(3);
    expect(html.match(/<legend\b[^>]*>[^<]+<\/legend>/g)?.map(legend => legend.replace(/<[^>]+>/g, ""))).toEqual(["Datos del comprobante", "Destinatario", "Ítems e IVA"]);
    expect(html).toContain("Seleccioná una empresa");
    expect(html).toMatch(/<details[^>]*><summary>Referencia técnica<\/summary><p>Clave de idempotencia: <code>/);
    expect(html).toContain(". Se reutiliza durante los reintentos de esta emisión.");
    expect(html).toMatch(/<button type="submit"[^>]*>Emitir comprobante<\/button>/);
    expect(html).not.toContain('role="alert"');
    expect(html).toMatch(/role="status"><\/p>/);
    expect(html.indexOf("Referencia técnica")).toBeGreaterThan(html.indexOf("Emitir comprobante"));
  });

  it("preserves labels, constraints and initial values without selecting a company", () => {
    const html = renderForm(true);
    for (const label of ["Empresa emisora", "CUIT emisor", "Tipo", "Concepto", "Punto de venta", "Fecha", "Tipo de documento", "Número", "Condición IVA", "Descripción", "Neto (pesos)", "Alícuota IVA"]) {
      expect(html).toContain(`>${label}<`);
    }
    for (const name of ["empresaId", "cbteTipo", "concepto", "ptoVta", "fecha", "docTipo", "docNro", "condicionIvaReceptor", "emisorCuit"]) {
      expect(html).toContain(`name="${name}"`);
    }
    const inputs = html.match(/<input\b[^>]*>/g) ?? [];
    const input = (name: string) => inputs.find(element => element.includes(`name="${name}"`)) ?? "";
    for (const attribute of ['inputMode="numeric"', 'readOnly=""', 'aria-readonly="true"', 'value=""']) expect(input("emisorCuit")).toContain(attribute);
    for (const attribute of ['type="number"', 'min="1"', 'required=""', 'value="1"']) expect(input("ptoVta")).toContain(attribute);
    expect(input("fecha")).toContain('type="date" required=""');
    expect(input("fecha")).toMatch(/value="\d{4}-\d{2}-\d{2}"/);
    for (const { name, value } of [{ name: "docTipo", value: "99" }, { name: "docNro", value: "0" }, { name: "condicionIvaReceptor", value: "5" }]) {
      expect(input(name)).toContain('required=""');
      expect(input(name)).toContain(`value="${value}"`);
      if (name !== "docNro") expect(input(name)).toContain('inputMode="numeric"');
    }
    expect(inputs.filter(element => element.includes('required=""'))).toHaveLength(7);
    expect(inputs.filter(element => element.includes('readOnly=""'))).toHaveLength(1);
    expect(inputs.filter(element => !element.includes('name=') && element.includes('required=""'))).toEqual([
      '<input required="" value=""/>',
      '<input type="number" min="0" step="0.01" required="" value=""/>',
    ]);
    const triggers = html.match(/<button\b[^>]*role="combobox"[^>]*>/g) ?? [];
    expect(triggers).toHaveLength(4);
    expect(triggers.every(trigger => !trigger.includes('disabled=""'))).toBe(true);
    expect(triggers[0]).toContain('aria-required="true"');
    expect(html).not.toMatch(/<aside\b|role="dialog"|Revisar y emitir|Emisión simulada/);
    expect(fetchGuard).not.toHaveBeenCalled();
    expect(html).toContain('type="number" min="0" step="0.01" required="" value=""');
    for (const value of ["Factura A", "Productos", "21%"]) expect(html).toContain(value);
  });

  it("keeps the exact homologation notice and removes the redundant eyebrow", async () => {
    configuration.environment = "homologacion";
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("<h1>Nuevo comprobante</h1>");
    expect(html).toContain("Completá los datos para emitir un comprobante de prueba.");
    expect(html).toContain('<strong class="homologation-banner">Homologación: sin validez fiscal</strong>');
    expect(html).not.toContain("Emisión fiscal");
  });

  it("routes operators to reviewed issuance in production without loading companies or rendering a form", async () => {
    configuration.environment = "production";
    configuration.getDb.mockClear();
    configuration.listClients.mockClear();
    try {
      const html = renderToStaticMarkup(await Page());
      expect(html).toContain("Producción · Emisión fiscal real");
      expect(html).toContain('href="/review?status=ready"');
      expect(html).not.toMatch(/Homologación|<form\b|type="submit"/);
      expect(configuration.getDb).not.toHaveBeenCalled();
      expect(configuration.listClients).not.toHaveBeenCalled();
      expect(fetchGuard).not.toHaveBeenCalled();
    } finally { configuration.environment = "homologacion"; }
  });
});
