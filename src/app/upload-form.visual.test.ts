import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CompanyContextProvider } from "./(app)/company-context";
import UploadForm from "./upload-form";

vi.mock("./(app)/company-context", async () => {
  const react = await import("react");
  const value = { ready: true, preference: { kind: "absent" }, select: vi.fn(), register: vi.fn() };
  const Context = react.createContext(value);
  return {
    CompanyContextProvider: ({ children }: { children: import("react").ReactNode }) => react.createElement(Context.Provider, { value }, children),
    useCompanyContext: () => react.useContext(Context),
    useCompanyGuard: vi.fn(),
  };
});

const client = { id: "company-1", razonSocial: "Empresa sintética", cuit: "30710145764" };
const render = () => renderToStaticMarkup(createElement(CompanyContextProvider, null, createElement(UploadForm, { clients: [client] })));
const css = readFileSync(new URL("./upload-form.module.css", import.meta.url), "utf8");
function rule(selector: string) {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start) + 1);
}

describe("source-derived upload hierarchy", () => {
  it("orders organization and files as exactly two form sections", () => {
    const html = render();
    expect(html.match(/<section\b/g)).toHaveLength(2);
    expect(html).toMatch(/<section[^>]*aria-labelledby="upload-company"/);
    expect(html).toContain('<h2 id="upload-company">01 · Organizá la carga</h2>');
    expect(html).toContain('<h2 id="upload-files">02 · Agregá los comprobantes</h2>');
    const files = html.indexOf('id="upload-files"');
    for (const control of ['aria-label="Empresa emisora"', 'aria-label="Destino de la carga"', 'name="batchName"']) {
      expect(html.indexOf(control)).toBeGreaterThan(0);
      expect(html.indexOf(control)).toBeLessThan(files);
    }
    expect(html).toContain('maxLength="100"');
    expect(html).toContain('href="/invoice-import?clientId=company-1"');
  });

  it("keeps truthful original-image guidance, save action and accessible privacy", () => {
    const html = render();
    expect(html).toMatch(/<aside[^>]*aria-labelledby="upload-help"/);
    expect(html).toContain('id="upload-help">El original siempre a mano');
    expect(html).toContain("Un mismo archivo no se repite dentro de una empresa.");
    expect(html).toContain("La emisión se solicita en un paso posterior.");
    expect(html).toContain("Nada se emite sin tu aprobación");
    expect(html).not.toContain("OCR pendiente de conectar");
    expect(html).not.toContain("llevar a revisión");
    expect(html).toContain("Guardar comprobantes");
    expect(html).toMatch(/<details[^>]*><summary>Privacidad y procesamiento de imágenes<\/summary>/);
    expect(html).toContain('aria-label="Fotos de comprobantes"');
    expect(html).toMatch(/<button(?=[^>]*type="submit")(?=[^>]*disabled)[^>]*>/);
  });

  it("keeps Excel as a concise separate action and places live feedback after the fixed submit button", () => {
    const html = render();
    expect(html).toContain("Importar desde Excel");
    expect(html.indexOf("Guardar comprobantes")).toBeLessThan(html.indexOf('role="status"'));
    expect(html.match(/CUIT 30710145764/g)).toHaveLength(1);
    expect(html).not.toContain("confirmá la importación antes de revisar");
  });

  it("keeps the visible file picker in the tab order and skips the clipped input", () => {
    const html = render();
    const input = html.match(/<input\b[^>]*\sid="receipt-photos"[^>]*>/)?.[0] ?? "";
    expect(input).toMatch(/\stype="file"/);
    expect(input).toMatch(/\stabindex="-1"/i);

    const picker = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)
      ?.find(button => button.endsWith("Elegir archivos</button>"));
    const attributes = picker?.match(/^<button\b[^>]*>/)?.[0] ?? "";
    expect(attributes).toMatch(/\stype="button"/);
    expect(attributes).not.toMatch(/\sdisabled(?:=|\s|>)/i);
    expect(attributes.match(/\stabindex="([^"]*)"/i)?.[1] ?? "0").toBe("0");
  });

  it("pins the approved columns, card, section and field geometry", () => {
    expect(rule(".layout")).toContain("grid-template-columns: minmax(0, 1fr) 310px;");
    expect(rule(".layout")).toContain("gap: 22px;");
    expect(rule(".layout .form")).toContain("padding: 0;");
    expect(rule(".layout .form")).toContain("border-radius: 11px;");
    expect(rule(".section")).toContain("padding: 23px;");
    expect(rule(".fields")).toContain("gap: 18px;");
    expect(rule(".aside")).toContain("padding: 22px;");
  });

  it("pins a vertical pale-blue dropzone without compact desktop overrides", () => {
    const drop = rule(".form :global(.dropzone)");
    for (const declaration of ["display: flex;", "flex-direction: column;", "min-height: 205px;", "padding: 25px;", "border: 1.5px dashed #d1e3f1;", "background: #fbfdff;", "border-radius: 9px;"]) expect(drop).toContain(declaration);
    const active = rule(".form :global(.dropzone.is-dragging)");
    expect(active).toContain("border-color: #88b7d6;");
    expect(active).toContain("background: #f0f8ff;");
    expect(rule(".form :global(.upload-icon)")).toContain("width: 48px; height: 48px;");
    expect(css).not.toContain("grid-template-columns: 38px");
    expect(css).not.toContain("max-height: 800px");
  });

  it("retains mobile guidance and the source responsive spacing", () => {
    expect(rule(".form :global(.upload-footer)")).toContain("padding: 20px 23px;");
    expect(css).toMatch(/@media \(max-width: 1050px\)\s*\{\s*\.layout \{ grid-template-columns: minmax\(0, 1fr\);/);
    const mobile = css.slice(css.indexOf("@media (max-width: 760px)"));
    expect(mobile).toContain(".section { padding: 20px; }");
    expect(mobile).toContain("min-height: 185px;");
    expect(mobile).toContain("padding: 17px;");
    expect(css).not.toMatch(/\.aside[^}]*display:\s*none/);
  });
});
