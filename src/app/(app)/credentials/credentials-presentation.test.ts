import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CertificateInfo } from "@/lib/credentials/pem";

const fixture = vi.hoisted<{ certificate: CertificateInfo | null; environment: string | null }>(() => ({ certificate: null, environment: "production" }));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/credentials/service", () => ({ getCredentialInfo: async () => fixture.certificate }));
vi.mock("@/lib/emission/environment", () => ({ resolveArcaEnvironment: () => {
  if (!fixture.environment) throw new Error("Invalid test environment");
  return fixture.environment;
} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import Page from "./page";
import CredentialsForm from "./credentials-form";

vi.stubGlobal("React", React);

const certificate: CertificateInfo = {
  subjectCn: "Representante de prueba con nombre extenso",
  cuit: null,
  notBefore: "2026-01-01T00:00:00Z",
  notAfter: "2027-01-01T00:00:00Z",
  fingerprint: "ab".repeat(32),
};
const representativeWarning = "Los datos mostrados corresponden al certificado público del representante, que puede diferir del CUIT de la empresa emisora autorizada. La clave privada nunca se vuelve a mostrar.";
const environmentWarning = "El modo de desarrollo de la aplicación no determina el ambiente fiscal de ARCA.";
const authenticationWarning = "Esta prueba solo verifica la autenticación WSAA para WSFE y Padrón A5; no emite comprobantes. El punto de venta, el emisor y las validaciones fiscales se comprueban por separado.";

function renderForm(environment: "production" | "homologacion" | null, loaded: boolean) {
  return renderToStaticMarkup(createElement(CredentialsForm, { environment, initialCertificate: loaded ? certificate : null }));
}

describe("credentials public SSR presentation (not browser layout verification)", () => {
  it("shows the direct heading and groups every public metadata label with its value", async () => {
    fixture.certificate = certificate;
    fixture.environment = "production";
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("<h1>Credenciales ARCA</h1>");
    expect(html).not.toContain("eyebrow");
    expect(html).toContain('aria-labelledby="certificate-heading"');
    for (const [label, value] of [
      ["Titular", certificate.subjectCn],
      ["CUIT", "No identificado en el certificado"],
      ["Válido desde", certificate.notBefore],
      ["Vencimiento", certificate.notAfter],
      ["Huella SHA-256", certificate.fingerprint],
    ]) expect(html).toMatch(new RegExp(`<div[^>]*><dt>${label}</dt><dd[^>]*>${value}</dd></div>`));
    expect(html).toContain(representativeWarning);
    expect(html).toContain("Reemplazar certificado y clave");
    expect(html).toContain("Entorno configurado: producción. ");
    expect(html).toContain(environmentWarning);
    expect(html).not.toContain("BEGIN PRIVATE");
  });

  it("keeps the empty state, initial upload and representative warning", async () => {
    fixture.certificate = null;
    fixture.environment = "homologacion";
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("No hay un certificado cargado.");
    expect(html).toContain("Subí el certificado y su clave privada para continuar con la configuración.");
    expect(html).toContain("Cargar certificado y clave");
    expect(html).not.toContain("<dl");
    expect(html).toContain(representativeWarning);
    expect(html).toContain("Entorno configurado: homologación. ");
    expect(html).toContain(environmentWarning);
  });

  const environments: Array<"production" | "homologacion" | null> = ["production", "homologacion", null];
  it.each(environments)("keeps upload constraints and the separate named authentication section for %s", environment => {
    const html = renderForm(environment, true);
    expect(html).toContain('aria-label="Certificado y clave privada"');
    expect(html.match(/<form\b/g)).toHaveLength(1);
    expect(html).toContain('name="certPem" rows="6" required=""');
    expect(html).toContain('name="keyPem" rows="8" required="" autoComplete="off"');
    expect(html).toContain("Certificado público (PEM)");
    expect(html).toContain("Clave privada (PEM)");
    expect(html).toMatch(/<button type="submit"[^>]*>Guardar credenciales<\/button>/);
    expect(html).toMatch(/<\/form><section[^>]*aria-labelledby="connection-check-heading"/);
    expect(html).toContain(authenticationWarning);
    expect(html).toContain('aria-live="polite" aria-busy="false"');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('role="status"');
    const checkButton = html.match(/<button[^>]*type="button"[^>]*>/)?.[0] ?? "";
    expect(checkButton.includes('disabled=""')).toBe(environment === null);
  });

  it("keeps connection checks disabled without a certificate and displays the invalid environment warning", async () => {
    expect(renderForm("production", false)).toMatch(/<button[^>]*type="button"[^>]*disabled=""/);
    fixture.certificate = certificate;
    fixture.environment = null;
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("Entorno configurado: no válido (prueba deshabilitada). ");
    expect(html).toContain(environmentWarning);
    expect(html).toContain("Probar conexión en ambiente no válido");
    expect(html).toMatch(/<button[^>]*type="button"[^>]*disabled=""/);
  });
});
