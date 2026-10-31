import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/review" }));
import AppNavigation, { CurrentPageContext, MobileNavigation } from "./app-navigation";

describe("workspace navigation", () => {
  it("keeps logout reachable inside the mobile dialog", () => {
    const html = renderToStaticMarkup(createElement(MobileNavigation));
    expect(html).toContain('aria-controls="mobile-navigation"');
    expect(html).toContain('aria-labelledby="mobile-navigation-title"');
    expect(html).toContain("Cerrar sesión");
    expect(html).toContain("Cerrar menú");
  });
  it("preserves every real destination and the current page", () => {
    const html = renderToStaticMarkup(createElement(AppNavigation));
    for (const href of ["/", "/batches", "/review", "/invoices", "/emission", "/clients", "/cuit-lookup", "/credentials"]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).toMatch(/<a(?=[^>]*href="\/review")(?=[^>]*aria-current="page")[^>]*>/);
    expect(renderToStaticMarkup(createElement(CurrentPageContext))).toContain("Revisión");
  });

  it("provides decorative icons without inventing unavailable actions", () => {
    const html = renderToStaticMarkup(createElement(AppNavigation));
    expect(html).toContain("<svg");
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("Ayuda");
    expect(html).not.toContain("Estudio Norte");
  });
});
