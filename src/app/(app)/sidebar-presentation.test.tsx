import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({ auth: async () => ({ user: { email: "" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/review" }));
vi.mock("./company-context", () => ({ CompanyContextProvider: ({ children }: { children: React.ReactNode }) => children, CompanyContextControl: () => null, CompanyContextLink: (props: React.ComponentProps<"a">) => createElement("a", props), useCompanyContext: () => null }));
import AppLayout from "./layout";

const css = readFileSync("src/app/globals.css", "utf8").replace(/\r\n/g, "\n");

describe("desktop sidebar presentation", () => {
  it("links the text-only wordmark to home with an accessible name", async () => {
    const html = renderToStaticMarkup(await AppLayout({ children: createElement("main", null, "Contenido") }));
    expect(html).toMatch(/<a(?=[^>]*class="brand")(?=[^>]*href="\/")(?=[^>]*aria-label="Facturly, inicio")[^>]*>facturly<\/a>/);
    expect(html).not.toContain("facturly-logo.png");
    expect(html).not.toContain('class="brand-mark"');
    expect(html).toContain("Ir al contenido");
    expect(html).toContain('id="workspace-content"');
    expect(html).toContain("Cerrar sesión");
  });

  it("uses the consolidated archive palette and centered text surface", () => {
    expect(css).toContain("--foreground: #0a0302;");
    expect(css).toContain("--powder: #b6e0f6;");
    expect(css).toContain(".nav-item[aria-current=page] { background: var(--powder); color: var(--foreground); font-weight: 700; }");
    expect(css).toMatch(/\.sidebar \.brand[^{}]*\{[^}]*text-align: center;[^}]*background: #fff/);
    expect(css).toContain(".sidebar :focus-visible, .mobile-navigation :focus-visible");
    expect(css).toContain("overflow-y: auto");
    expect(css).not.toContain("min-width: 721px");
  });

  it("shares the archive navigation palette with the accessible mobile drawer", () => {
    expect(css).toContain("@media (max-width: 760px) {\n  .sidebar { display: none; }");
    expect(css).toMatch(/\.mobile-navigation\s*\{[^}]*background: var\(--foreground\)/);
    expect(css).toContain(".mobile-navigation { inset: 0 auto 0 0;");
  });
});
