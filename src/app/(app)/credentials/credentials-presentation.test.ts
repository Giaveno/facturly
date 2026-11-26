import { readFileSync } from "node:fs";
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

const css = readFileSync(new URL("./credentials.module.css", import.meta.url), "utf8");
const [desktopCss = "", mobileCss = ""] = css.split("@media (max-width: 760px)");

function rule(source: string, selector: string) {
  const start = source.indexOf(`${selector} {`);
  expect(start, `Missing CSS selector ${selector}`).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf("}", start) + 1);
}

describe("credentials local prototype styling (structural, not computed layout)", () => {
  it("uses equal real cards and the original spacing without adding demo cards", () => {
    expect(rule(desktopCss, ".page")).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
    expect(rule(desktopCss, ".page")).toContain("gap: 0 20px");
    const cards = rule(desktopCss, ".page .summary, .page .upload");
    for (const declaration of ["padding: 24px", "border: 1px solid #e9e9ed", "border-radius: 11px", "background: #fff", "box-shadow: 0 8px 30px #0a030205"]) expect(cards).toContain(declaration);
    expect(rule(desktopCss, ".page .metadata")).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
  });

  it("matches the final neutral heading, subtitle and red controls", () => {
    const heading = rule(desktopCss, ".page .heading h1");
    for (const declaration of ["font-size: 28px", "font-weight: 750", "line-height: 1.35", "letter-spacing: -1.1px", "color: #0a0302"]) expect(heading).toContain(declaration);
    expect(rule(desktopCss, ".page .heading")).toContain("margin-bottom: 27px");
    for (const declaration of ["font-size: 12px", "margin: 7px 0 0", "color: #817b83"]) expect(rule(desktopCss, ".page .lede")).toContain(declaration);
    expect(rule(desktopCss, ".editor button[type=\"submit\"]")).toContain("background: #e30b21");
    expect(rule(desktopCss, ".editor button[type=\"submit\"]:hover:not(:disabled)")).toContain("background: #c7071d");
    expect(rule(desktopCss, ".editor .fields label")).toContain("color: #655b65");
    expect(rule(desktopCss, ".editor .fields textarea")).toContain("color: #342c34");
  });

  it("wraps long public identities and keeps diagnostics, warnings and controls visible", () => {
    expect(rule(desktopCss, ".page .metadata dd")).toContain("overflow-wrap: anywhere");
    expect(rule(desktopCss, ".editor .report")).toContain("overflow-wrap: anywhere");
    expect(rule(desktopCss, ".editor .report li")).toContain("border-top: 1px solid #e9e9ed");
    expect(rule(desktopCss, ".editor button:focus-visible, .editor textarea:focus-visible")).toContain("outline: 3px solid #b6e0f6");
    expect(css).not.toMatch(/display:\s*none|visibility:\s*hidden|overflow:\s*hidden|text-overflow:\s*ellipsis/);
  });

  it("stacks real cards and PEM fields at 760px without hiding metadata or actions", () => {
    expect(rule(mobileCss, ".page")).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(rule(mobileCss, ".page .heading h1")).toContain("font-size: 24px");
    expect(rule(mobileCss, ".page .heading")).toContain("margin-bottom: 22px");
    expect(rule(mobileCss, ".editor .fields")).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(rule(mobileCss, ".editor button")).toContain("width: 100%");
  });
});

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

  it("does not infer expiry or connection from incomplete public metadata", async () => {
    fixture.certificate = { ...certificate, notAfter: "", fingerprint: "0123456789abcdef".repeat(16) };
    fixture.environment = "production";
    const html = renderToStaticMarkup(await Page());
    expect(html).toMatch(/<dt>Vencimiento<\/dt><dd[^>]*><\/dd>/);
    expect(html).toContain(fixture.certificate.fingerprint);
    expect(html).toContain(representativeWarning);
    expect(html).toContain(authenticationWarning);
    expect(html).not.toContain("Autenticación verificada");
    expect(html).not.toContain("No conectado");
    expect(html).toContain("Guardar credenciales");
    expect(html).toContain("Probar conexión en producción");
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
