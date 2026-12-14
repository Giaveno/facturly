import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/credentials/service", () => ({ getCredentialInfo: async () => null }));
vi.mock("@/lib/emission/environment", () => ({ resolveArcaEnvironment: () => "homologacion" }));
vi.mock("@/lib/clients/clients", () => ({ listClients: async () => [{ id: "company-1", razonSocial: "Empresa con identidad extensa", cuit: "30710145764", ptoVta: 3, condicionIva: "ri", delegationEnabled: false }] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import ClientsPage from "./page";
import ClientsForm from "./clients-form";

describe("Empresas presentation", () => {
  it("introduces Empresas and links to the actual creation form without a redundant eyebrow", async () => {
    const html = renderToStaticMarkup(await ClientsPage());
    expect(html).toContain("<h1>Empresas</h1>");
    expect(html).toContain("Tus clientes del estudio. Cada empresa es un emisor independiente.");
    expect(html).toContain('href="#new-company"');
    expect(html).toContain('id="new-company"');
    expect(html).toContain("Agregar empresa");
    expect(html).not.toContain("Organización");
    expect(html).toContain("1 de 1 empresas");
    expect(html).toContain("Sin delegación");
    expect(html).toContain("Administrar empresa");
    expect(html).toContain("La delegación local registra tu configuración, pero no otorga permisos en ARCA. La autorización debe gestionarse por separado en ARCA.");
  });

  it("groups registration fields semantically without changing constraints or defaults", () => {
    const html = renderToStaticMarkup(React.createElement(ClientsForm));
    expect(html).toContain("<legend>Datos fiscales</legend>");
    expect(html).toMatch(/<fieldset[^>]*>[\s\S]*name="razonSocial"[\s\S]*name="cuit"[\s\S]*name="ptoVta"[\s\S]*name="condicionIva"[\s\S]*<\/fieldset>/);
    expect(html).toMatch(/<input(?=[^>]*name="razonSocial")(?=[^>]*required="")[^>]*>/);
    expect(html).toMatch(/<input(?=[^>]*name="cuit")(?=[^>]*required="")[^>]*>/);
    expect(html).toMatch(/<input(?=[^>]*name="ptoVta")(?=[^>]*type="number")(?=[^>]*min="1")(?=[^>]*max="99998")(?=[^>]*required="")[^>]*>/);
    expect(html).toMatch(/<input(?=[^>]*name="createDelegation")(?=[^>]*type="checkbox")(?=[^>]*checked="")[^>]*>/);
    for (const label of ["Responsable Inscripto", "Registrar la delegación de servicio web de facturación", "Crear cliente"]) expect(html).toContain(label);
  });
});
