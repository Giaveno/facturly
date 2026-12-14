import { readFileSync } from "node:fs";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({ auth: async () => ({ user: { email: "" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/review" }));
vi.mock("./company-context", () => ({
  CompanyContextProvider: ({ children }: { children: React.ReactNode }) => children,
  CompanyContextControl: () => null,
  CompanyContextLink: (props: React.ComponentProps<"a">) => createElement("a", props),
  useCompanyContext: () => null,
}));
import AppLayout from "./layout";

vi.stubGlobal("React", React);

describe("fiscal status in the shared header", () => {
  it.each([
    ["production", "false", undefined, "ARCA Producción", "Facturación desactivada"],
    ["homologacion", "false", undefined, "ARCA Homologación", "Facturación desactivada"],
    ["production", "true", "00000000-0000-4000-8000-000000000001", "ARCA Producción", "Facturación real habilitada"],
    ["production", "true", undefined, "ARCA Producción", "Facturación bloqueada por configuración"],
    ["homologacion", "true", undefined, "ARCA Homologación", "Facturación de prueba habilitada"],
    [undefined, undefined, undefined, "ARCA sin configurar", "Facturación desactivada"],
  ])("renders the environment and billing status (case %#)", async (environment, enabled, pilot, label, billing) => {
    try {
      vi.stubEnv("ARCA_ENV", environment);
      vi.stubEnv("EMISSIONS_ENABLED", enabled);
      vi.stubEnv("ARCA_PRODUCTION_PILOT_INVOICE_ID", pilot);
      const html = renderToStaticMarkup(await AppLayout({ children: null }));
      expect(html).toContain(label);
      expect(html).toContain(billing);
      if (pilot) expect(html).not.toContain(pilot);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

const css = readFileSync("src/app/globals.css", "utf8");

function rules(selector: string) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(match => match[1]?.trim() === selector)
    .map(match => match[2] ?? "");
}

function singleRule(selector: string) {
  const matches = rules(selector);
  expect(matches, `${selector} must have one consolidated rule`).toHaveLength(1);
  return matches[0] ?? "";
}

function media(query: string) {
  const start = css.indexOf(`@media (${query})`);
  expect(start).toBeGreaterThanOrEqual(0);
  let depth = 1;
  const open = css.indexOf("{", start);
  let end = open + 1;
  for (; end < css.length && depth; end++) {
    if (css[end] === "{") depth++;
    if (css[end] === "}") depth--;
  }
  return css.slice(open + 1, end - 1);
}

function declaration(block: string | undefined, property: string, value: string) {
  expect(block).toContain(`${property}: ${value};`);
}

describe("ZIP-derived shared visual contract", () => {
  it("uses the final archive palette without later root or legacy colour overrides", () => {
    const root = singleRule(":root");
    for (const [property, value] of Object.entries({
      "--background": "#f6f7f9", "--foreground": "#0a0302", "--muted": "#817b83",
      "--border": "#e9e9ed", "--surface": "#fff", "--primary": "#e30b21",
      "--powder": "#b6e0f6", "--shadow": "0 8px 30px #0a030205",
      "--blue": "var(--primary)", "--blue-soft": "var(--powder)",
    })) declaration(root, property, value);
    for (const old of ["#f5f4ef", "#174cdb", "#0e3bb9", "Arial", "1320px", "224px", "Segoe UI"]) expect(css).not.toContain(old);
  });

  it("declares archive typography with offline system fallbacks and heading metrics", () => {
    expect(singleRule("body")).toContain('font-family: "DM Sans", system-ui, sans-serif;');
    expect(singleRule("h1, h2, h3, .brand, .numeric")).toContain("font-family: Manrope, system-ui, sans-serif;");
    const headings = rules(".page-heading h1, .app-main main h1");
    expect(headings).toHaveLength(2);
    const heading = headings[0];
    expect(headings[1]?.trim()).toBe("font-size: 24px;");
    for (const [key, value] of Object.entries({ "font-size": "28px", "font-weight": "750", "line-height": "1.35", "letter-spacing": "-1.1px" })) declaration(heading, key, value);
    for (const [key, value] of Object.entries({ "font-size": "17px", "font-weight": "750", "letter-spacing": "-.4px" })) declaration(singleRule("h2"), key, value);
    expect(css).not.toMatch(/@import|https?:\/\//);
  });

  it("consolidates fixed desktop shell geometry and sticky topbar", () => {
    expect(rules(".sidebar")).toHaveLength(3);
    expect(rules(".topbar")).toHaveLength(3);
    const sidebar = rules(".sidebar")[0];
    for (const [key, value] of Object.entries({ position: "fixed", width: "238px", padding: "29px 17px 16px", background: "var(--foreground)" })) declaration(sidebar, key, value);
    declaration(rules(".app-shell")[0], "padding-left", "238px");
    const topbar = rules(".topbar")[0];
    for (const [key, value] of Object.entries({ height: "79px", padding: "0 35px", position: "sticky", top: "0" })) declaration(topbar, key, value);
    const content = rules(".page-content, .app-main main:not(.page-content)")[0];
    declaration(content, "max-width", "1620px");
    declaration(content, "padding", "31px 35px 35px");
    expect(css).not.toMatch(/\.sidebar\s+\.(nav-item|workspace-identity)\s*\{/);
  });

  it("keeps powder selection and centered text branding shared with the real mobile drawer", () => {
    declaration(singleRule(".nav-item[aria-current=page]"), "background", "var(--powder)");
    declaration(singleRule(".nav-item[aria-current=page]"), "color", "var(--foreground)");
    declaration(singleRule(".sidebar .brand"), "text-align", "center");
    declaration(singleRule(".mobile-navigation"), "background", "var(--foreground)");
    declaration(singleRule(".sidebar :focus-visible, .mobile-navigation :focus-visible"), "outline", "3px solid var(--powder)");
    expect(singleRule("button:disabled")).toContain("cursor: not-allowed;");
  });

  it("matches archive breakpoints without obsolete shell overrides", () => {
    const compact = media("max-width: 1250px");
    expect(compact).toContain("width: 212px;");
    expect(compact).toContain("padding-left: 212px;");
    expect(compact).toContain("padding: 25px;");
    const mobile = media("max-width: 760px");
    expect(mobile).toContain(".sidebar { display: none; }");
    expect(mobile).toContain(".app-shell { padding-left: 0; }");
    expect(mobile).toContain("height: 63px; padding: 0 17px;");
    expect(mobile).toContain("padding: 23px 17px;");
    expect(mobile).toContain("font-size: 24px;");
    expect(media("min-width: 1550px")).toContain("padding-top: 38px;");
    expect(css).not.toContain("min-width: 721px");
  });

  it("keeps the production environment label emphasized without losing narrow-screen wrapping", () => {
    const production = singleRule(".environment.environment-production");
    declaration(production, "background", "#e9f8f1");
    declaration(production, "color", "#126043");
    declaration(production, "font-size", "11px");
    declaration(production, "font-weight", "700");
    declaration(singleRule(".billing-live"), "background", "#b31031");
    expect(media("max-width: 760px")).toMatch(/\.environment\s*\{[^}]*white-space: normal;/);
  });

  it("uses compact reference CTAs and source form/table state colours", () => {
    const button = singleRule(".button, button[type=submit]");
    for (const [key, value] of Object.entries({ "min-height": "37px", "border-radius": "7px", "font-size": "11px", padding: "10px 15px" })) declaration(button, key, value);
    expect(singleRule(".button:hover, button[type=submit]:not(:disabled):hover")).toContain("background: #c7071d;");
    expect(singleRule(".app-main th")).toContain("background: #fafafd;");
    expect(singleRule(".status-ready")).toContain("background: #eaf6fd;");
    expect(css).toContain("box-shadow: 0 0 0 3px #b6e0f630;");
  });

  it("preserves the public authenticated shell, text-only home link, logout and skip target", async () => {
    const html = renderToStaticMarkup(await AppLayout({ children: createElement("main", null, "Contenido") }));
    expect(html).toMatch(/<a(?=[^>]*class="brand")(?=[^>]*href="\/")(?=[^>]*aria-label="Facturly, inicio")[^>]*>facturly<\/a>/);
    expect(html).not.toContain('class="brand-mark"');
    expect(html).not.toContain("facturly-logo.png");
    expect(html).toContain('href="#workspace-content"');
    expect(html).toContain('id="workspace-content"');
    expect(html).toContain("Cerrar sesión");
    expect(html).toContain('aria-controls="mobile-navigation"');
    expect(html).not.toContain("Sin emisión real");
  });
});
