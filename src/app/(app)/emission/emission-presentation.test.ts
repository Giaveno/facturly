import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const configuration = vi.hoisted(() => ({ environment: "homologacion" }));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/clients/clients", () => ({ listClients: async () => [] }));
vi.mock("@/lib/emission/environment", () => ({ resolveArcaEnvironment: () => configuration.environment }));

import EmissionForm from "./emission-form";
import Page from "./page";

vi.stubGlobal("React", React);

const companies = [{ id: "company-1", razonSocial: "Empresa con un nombre extenso para emisión", cuit: "20123456786" }];

function renderForm(withCompanies: boolean) {
  return renderToStaticMarkup(createElement(EmissionForm, { environment: "homologacion", companies: withCompanies ? companies : [] }));
}

describe("emission presentation server markup (not browser layout verification)", () => {
  it.each([true, false])("groups the initial form into three named fieldsets, companies: %s", (withCompanies) => {
    const html = renderForm(withCompanies);
    expect(html).toContain('aria-label="Formulario de emisión"');
    expect(html.match(/<form\b/g)).toHaveLength(1);
    expect(html.match(/<fieldset\b/g)).toHaveLength(3);
    expect(html.match(/<legend\b[^>]*>[^<]+<\/legend>/g)?.map(legend => legend.replace(/<[^>]+>/g, ""))).toEqual(["Datos del comprobante", "Destinatario", "Ítems e IVA"]);
    expect(html).toContain("Seleccioná una empresa");
    expect(html).toContain("Clave de idempotencia: <code>");
    expect(html).toContain(". Se reutiliza durante los reintentos de esta emisión.");
    expect(html).toMatch(/<button type="submit"[^>]*>Emitir comprobante<\/button>/);
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('role="status"');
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
    expect(html).toContain('type="number" min="0" step="0.01" required="" value=""');
    for (const value of ["Factura A", "Productos", "21%"]) expect(html).toContain(value);
  });

  it("keeps the exact homologation notice and removes the redundant eyebrow", async () => {
    configuration.environment = "homologacion";
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("<h1>Nuevo comprobante</h1>");
    expect(html).toContain("Completá los datos y emití un comprobante en el ambiente configurado.");
    expect(html).toContain('<strong class="homologation-banner">Homologación: sin validez fiscal</strong>');
    expect(html).not.toContain("Emisión fiscal");
  });

  it("does not display the homologation notice in production", async () => {
    configuration.environment = "production";
    const html = renderToStaticMarkup(await Page());
    expect(html).not.toContain("Homologación: sin validez fiscal");
    configuration.environment = "homologacion";
  });
});
