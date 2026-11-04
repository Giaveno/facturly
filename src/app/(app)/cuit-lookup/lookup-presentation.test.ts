import React from "react";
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
  Object.assign(presentation.state, { cuit: "", checking: false, report: null, error: null });
});

const fingerprint = "a".repeat(64);
const renderForm = (enabled = true, identity: string | null = fingerprint) => renderToStaticMarkup(React.createElement(LookupForm, { enabled, fingerprint: identity }));

describe("Consulta de CUIT presentation", () => {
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
      [renderForm(false), "Disponible solo con ARCA_ENV=homologacion."],
      [renderForm(true, null), "Cargue un certificado válido en Credenciales ARCA y actualice esta página."],
    ]) {
      expect(html).toContain(message);
      expect(html).toMatch(/<input[^>]*disabled=""/);
      expect(html).toMatch(/<button[^>]*disabled=""/);
    }
  });

  it("labels the result region and preserves long returned values and test-data caveats", () => {
    const name = "Empresa".repeat(55);
    presentation.state.report = { cuit: "30710145764", fingerprint, environment: "homologacion", checkedAt: "2026-10-28T00:00:00Z", authentication: "authenticated", dataResponse: "received", status: "found", condition: "no-determinada", reason: "no_supported_tax", razonSocial: name };
    const html = renderForm();
    expect(html).toMatch(/<div[^>]*role="status"[^>]*aria-labelledby="lookup-result-title"/);
    expect(html).toContain('<h2 id="lookup-result-title">Resultado de homologación</h2>');
    expect(html).toContain(`Nombre o razón social: ${name}`);
    expect(html).toContain("CUIT consultado: 30710145764. Entorno: homologación.");
    expect(html).toContain("Autenticación WSAA: correcta. Respuesta del Padrón: recibida.");
    expect(html).toContain("Condición frente al IVA: <strong>No determinada</strong>.");
    expect(html).toContain("El Padrón devolvió datos de la persona, pero no evidencia suficiente para determinar una condición soportada. La ausencia de IVA no significa exención.");
    expect(html).toContain("Fecha de consulta: 2026-10-28T00:00:00Z. El resultado no se actualiza automáticamente.");
  });

  it("keeps errors announced without displaying a result or inventing success", () => {
    presentation.state.error = "La consulta superó el tiempo de espera. Puede reintentar.";
    const html = renderForm();
    expect(html).toMatch(/<p[^>]*role="alert"[^>]*>La consulta superó el tiempo de espera. Puede reintentar.<\/p>/);
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain("Autenticación WSAA: correcta");
  });
});
