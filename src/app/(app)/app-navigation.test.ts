import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ pathname: "/review", companyId: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));
vi.mock("./company-context", async () => {
  const { companyHref } = await import("@/lib/company-context");
  return { useCompanyContext: () => ({ href: (pathname: string) => companyHref(pathname, navigation.companyId) }) };
});
afterEach(() => { navigation.pathname = "/review"; navigation.companyId = ""; });
import AppNavigation, { CurrentPageContext, MobileNavigation } from "./app-navigation";

describe("workspace navigation", () => {
  const destinations = ["/dashboard", "/", "/invoice-import", "/batches", "/review", "/invoices", "/control-fiscal", "/emission", "/clients", "/cuit-lookup", "/credentials"];
  it.each(destinations)("preserves %s as the active desktop/mobile destination without context", pathname => {
    navigation.pathname = pathname;
    for (const Component of [AppNavigation, MobileNavigation]) {
      const html = renderToStaticMarkup(createElement(Component));
      expect(html).toContain(`href="${pathname}"`);
      expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    }
  });
  it.each(destinations)("adapts only supported links while preserving the active %s route with known context", pathname => {
    navigation.pathname = pathname;
    navigation.companyId = "11111111-1111-4111-8111-111111111111";
    for (const Component of [AppNavigation, MobileNavigation]) {
      const html = renderToStaticMarkup(createElement(Component));
      expect(html).toContain(`href="/?clientId=${navigation.companyId}"`);
      expect(html).toContain(`href="/invoice-import?clientId=${navigation.companyId}"`);
      expect(html).toContain(`href="/review?company=${navigation.companyId}&amp;status=pending&amp;page=1"`);
      for (const route of destinations.filter(route => !["/", "/invoice-import", "/review"].includes(route))) expect(html).toContain(`href="${route}"`);
      expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    }
  });
  it("keeps Control fiscal in the desktop and mobile tab order as the current link", () => {
    navigation.pathname = "/control-fiscal";
    for (const Component of [AppNavigation, MobileNavigation]) {
      const html = renderToStaticMarkup(createElement(Component));
      const link = html.match(/<a [^>]*href="\/control-fiscal"[^>]*>.*?<\/a>/)?.[0];
      expect(link).toContain("Control fiscal");
      expect(link).toContain('aria-current="page"');
      expect(link).not.toMatch(/tabindex="-1"/i);
    }
    expect(renderToStaticMarkup(createElement(CurrentPageContext))).toContain("Control fiscal");
  });
  it("keeps logout reachable inside the mobile dialog", () => {
    const html = renderToStaticMarkup(createElement(MobileNavigation));
    expect(html).toContain('aria-controls="mobile-navigation"');
    expect(html).toContain('aria-labelledby="mobile-navigation-title"');
    expect(html).toContain("Cerrar sesión");
    expect(html).toContain("Cerrar menú");
  });
  it("preserves every real destination and the current page", () => {
    const html = renderToStaticMarkup(createElement(AppNavigation));
    for (const href of destinations) {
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
