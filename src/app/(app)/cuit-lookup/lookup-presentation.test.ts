import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LookupState } from "./lookup-workflow";

const presentation = vi.hoisted(() => {
  const state: LookupState = { cuit: "", checking: false, report: null, error: null };
  return { state };
});
vi.mock("@/lib/db/client", () => ({ getDb: vi.fn(() => { throw new Error("Database must not be accessed"); }) }));
vi.mock("@/lib/credentials/service", () => ({ getCredentialInfo: vi.fn(() => { throw new Error("Credentials must not be accessed"); }) }));
vi.mock("./lookup-workflow", async importOriginal => {
  const workflow = await importOriginal<typeof import("./lookup-workflow")>();
  return { ...workflow, initialLookupState: presentation.state };
});
import CuitLookupPage from "./page";
import LookupForm from "./lookup-form";

beforeEach(() => {
  vi.stubEnv("ARCA_ENV", "disabled-offline");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network must not be accessed"); }));
  Object.assign(presentation.state, { cuit: "", checking: false, report: null, error: null });
});

const fingerprint = "a".repeat(64);
const renderForm = (enabled = true, identity: string | null = fingerprint) => renderToStaticMarkup(React.createElement(LookupForm, { enabled, fingerprint: identity }));

const css = readFileSync(new URL("./lookup.module.css", import.meta.url), "utf8");
const rule = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = css.match(new RegExp(`${escaped}\\s*\\{([^}]+)\\}`))?.[1];
  expect(body, selector).toBeDefined();
  return body ?? "";
};

describe("Consulta de CUIT presentation", () => {
  it("uses the compact local heading, neutral palette and 600px lookup surface", () => {
    expect(rule(".lookup")).toContain("max-width: 600px");
    expect(rule(".page")).toContain("color: #0a0302");
    expect(rule(".page .heading")).toContain("margin-bottom: 27px");
    for (const declaration of ["font-size: 28px", "font-weight: 750", "letter-spacing: -1.1px", "line-height: 1.35"]) {
      expect(rule(".page .heading h1")).toContain(declaration);
    }
    for (const declaration of ["font-size: 12px", "margin-top: 7px", "line-height: 1.7"]) {
      expect(rule(".heading :global(.lede)")).toContain(declaration);
    }
    for (const declaration of ["padding: 23px", "border: 1px solid #e9e9ed", "border-radius: 11px", "background: #fff", "box-shadow: 0 8px 30px #0a030205"]) {
      expect(rule(".form")).toContain(declaration);
      expect(rule(".result")).toContain(declaration);
    }
  });

  it("aligns the real input and explicit submit while retaining help and limits below", () => {
    expect(rule(".workspace")).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(rule(".form")).toContain("grid-template-columns: minmax(0, 1fr) auto");
    expect(rule(".form button")).toContain("grid-area: 2 / 2");
    expect(rule(".form .help")).toContain("grid-column: 1 / -1");
    expect(rule(".form input")).toContain("min-height: 39px");
    expect(rule(".form label")).toContain("color: #655b65");
    expect(rule(".form input")).toContain("color: #342c34");
    expect(rule(".form button")).toContain("background: #e30b21");
    expect(rule(".form button:not(:disabled):hover")).toContain("background: #c7071d");
    expect(rule(".lookup .notice")).toContain("border-left: 3px solid #b6e0f6");
    expect(rule(".form input:focus-visible, .form button:focus-visible")).toContain("outline: 3px solid #4e829f");
  });

  it("keeps long results and every explanatory region untruncated with narrow controls stacked", () => {
    expect(rule(".lookup p")).toContain("overflow-wrap: anywhere");
    expect(rule(".result")).toContain("min-width: 0");
    expect(rule(".form button")).toContain("white-space: normal");
    expect(css).not.toMatch(/display:\s*none|visibility:\s*hidden|overflow:\s*hidden|text-overflow:\s*ellipsis|line-clamp/);
    const mobile = css.slice(css.indexOf("@media (max-width: 760px)"));
    expect(mobile).toContain("font-size: 24px");
    expect(mobile).toContain("margin-bottom: 22px");
    expect(mobile).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(mobile).toContain("grid-area: auto");
    expect(mobile).toContain("width: 100%");
  });
  it("introduces the screen directly without the redundant eyebrow", async () => {
    const html = renderToStaticMarkup(await CuitLookupPage());
    expect(html).toContain("<h1>Consulta de CUIT</h1>");
    expect(html).not.toContain("Consulta de prueba");
    expect(html).toContain("Consulte la condición frente al IVA devuelta por el Padrón de homologación, sin emitir comprobantes.");
  });

  it("groups the existing field and preserves its constraints, help and safety boundaries", () => {
    const html = renderForm();
    expect(html).toMatch(/<form[^>]*aria-labelledby="lookup-label"/);
    expect(html).toMatch(/<label[^>]*id="lookup-label"[^>]*for="lookup-cuit"/);
    expect(html).toMatch(/<input(?=[^>]*id="lookup-cuit")(?=[^>]*name="cuit")(?=[^>]*type="text")(?=[^>]*inputMode="numeric")(?=[^>]*autoComplete="off")(?=[^>]*maxLength="32")(?=[^>]*aria-describedby="lookup-help")(?=[^>]*required="")[^>]*>/);
    expect(html).toContain("Se admiten espacios y guiones. Se valida el dígito verificador antes de consultar. Espere 15 segundos entre consultas de CUIT diferentes.");
    expect(html).toContain("Homologación: datos de prueba; no acredita situación fiscal real");
    expect(html).toContain("Esta consulta autentica con las credenciales guardadas y solicita datos de prueba al Padrón. No acredita habilitación para facturar.");
    expect(html).toContain("Solo consulta: no crea clientes, pagadores ni comprobantes, no modifica inscripciones y no emite facturas.");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*>Consultar condición frente al IVA<\/button>/);
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('role="alert"');
  });

  it("preserves disabled environment and credential guidance", () => {
    for (const [html, message] of [
      [renderForm(false), "Disponible solo con ARCA_ENV=homologacion o production."],
      [renderForm(true, null), "Cargue un certificado válido en Credenciales ARCA y actualice esta página."],
    ]) {
      expect(html).toContain(message);
      expect(html).toMatch(/<input[^>]*disabled=""/);
      expect(html).toMatch(/<button[^>]*disabled=""/);
    }
  });

  it("labels the result region and preserves long returned values and test-data caveats", () => {
    const name = "Empresa".repeat(55);
    presentation.state.report = { cuit: "30710145764", fingerprint, environment: "homologacion", source: "ws_sr_constancia_inscripcion", fiscalProfile: { monotributoCategory: null, activities: [] }, checkedAt: "2026-10-28T00:00:00Z", authentication: "authenticated", dataResponse: "received", status: "found", condition: "no-determinada", reason: "no_supported_tax", razonSocial: name };
    const html = renderForm();
    expect(html).toMatch(/<div[^>]*role="status"[^>]*aria-labelledby="lookup-result-title"/);
    expect(html).toContain('<h2 id="lookup-result-title">Resultado de homologación</h2>');
    expect(html).toContain(`Nombre o razón social: ${name}`);
    expect(html).toContain("CUIT consultado: 30710145764. Entorno: homologación.");
    expect(html).toContain("Autenticación WSAA: correcta. Respuesta del Padrón: recibida.");
    expect(html).toContain("Condición frente al IVA: <strong>Sin inscripción de IVA o Monotributo informada por ARCA</strong>.");
    expect(html).not.toContain("IVA exento");
    expect(html).toContain("Fecha de consulta: 2026-10-28T00:00:00Z. El resultado no se actualiza automáticamente.");
  });

  it.each([
    ["no-determinada", "ambiguous_data", "No determinada"],
    ["exento", "explicit_tax", "IVA exento"],
  ] as const)("presents %s reason %s with a separate label", (condition, reason, label) => {
    presentation.state.report = { cuit: "30710145764", fingerprint, environment: "homologacion", source: "ws_sr_constancia_inscripcion", fiscalProfile: { monotributoCategory: null, activities: [] }, checkedAt: "2026-10-28T00:00:00Z", authentication: "authenticated", dataResponse: "received", status: "found", condition, reason };
    const html = renderForm();
    expect(html).toContain(`Condición frente al IVA: <strong>${label}</strong>.`);
    expect(html).not.toContain("Sin inscripción de IVA o Monotributo informada por ARCA");
  });

  it("labels production as real data and renders current category and activity periods without inventing history", () => {
    presentation.state.report = { cuit: "30710145764", fingerprint, environment: "production", source: "ws_sr_constancia_inscripcion", checkedAt: "2026-10-28T00:00:00Z", authentication: "authenticated", dataResponse: "received", status: "found", condition: "monotributista", reason: "explicit_tax", fiscalProfile: { monotributoCategory: { category: "B", id: 11, description: "B LOCACIONES DE SERVICIO", period: "202408" }, activities: [{ id: 620100, period: "201904" }] } };
    const html = renderToStaticMarkup(React.createElement(LookupForm, { enabled: true, fingerprint, environment: "production" }));
    expect(html).toContain("Resultado de producción"); expect(html).toContain("Producción: datos fiscales reales");
    expect(html).toContain("B LOCACIONES DE SERVICIO"); expect(html).toContain("202408");
    expect(html).toContain("620100"); expect(html).toContain("201904"); expect(html).toContain("ws_sr_constancia_inscripcion");
    expect(html).not.toMatch(/datos de prueba|respuesta de prueba|Resultado de homologación/);
    expect(html).toContain("no reconstruye el historial");
  });
  it("keeps errors announced without displaying a result or inventing success", () => {
    presentation.state.error = "La consulta superó el tiempo de espera. Puede reintentar.";
    const html = renderForm();
    expect(html).toMatch(/<p[^>]*role="alert"[^>]*>La consulta superó el tiempo de espera. Puede reintentar.<\/p>/);
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain("Autenticación WSAA: correcta");
  });
});
