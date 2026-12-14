import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ usePathname: vi.fn(), useRouter: vi.fn(() => ({ refresh: vi.fn() })) }));
vi.mock("next-auth/react", () => ({ signOut: vi.fn() }));
import { usePathname } from "next/navigation";
import AppNavigation, { CurrentPageContext } from "../app-navigation";
import ImportForm from "../clients/[id]/import-form";
import FiscalProfile from "../clients/[id]/fiscal-profile";
beforeEach(() => { vi.mocked(usePathname).mockReturnValue("/"); });
it("preserves OCR upload and all existing navigation alongside the new dashboard", () => {
  const html = renderToStaticMarkup(React.createElement(AppNavigation));
  for (const href of ["/", "/batches", "/review", "/invoices", "/emission", "/clients", "/cuit-lookup", "/credentials", "/dashboard"]) expect(html).toContain(`href="${href}"`);
  expect(html).toMatch(/<a(?=[^>]*href="\/")(?=[^>]*aria-current="page")[^>]*>/); expect(html).toContain("Cargar comprobantes");
});
it("nested client navigation highlights Clientes and exposes the right breadcrumb", () => {
  vi.mocked(usePathname).mockReturnValue("/clients/11111111-1111-4111-8111-111111111111");
  const html = renderToStaticMarkup(React.createElement(AppNavigation));
  expect(html).toMatch(/<a(?=[^>]*href="\/clients")(?=[^>]*aria-current="page")[^>]*>/);
  const breadcrumb = renderToStaticMarkup(React.createElement(CurrentPageContext));
  expect(breadcrumb).toContain('href="/clients"'); expect(breadcrumb).toContain("Historial del cliente");
});
it("initial import render cannot confirm, has one file selector and does not issue network requests", () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  const html = renderToStaticMarkup(React.createElement(ImportForm, { clientId: "synthetic" }));
  expect(html).not.toContain("Martin"); expect(html).toContain("Exportá Mis Comprobantes Emitidos");
  expect(html).toContain("Incluye todos los tipos y puntos de venta del período");
  expect(html).toContain("Previsualizar sin guardar"); expect(html).not.toContain("2. Confirmar importación"); expect(html).not.toContain("multiple="); expect(html).not.toContain("/emission"); expect(fetch).not.toHaveBeenCalled(); fetch.mockRestore();
});
it("fiscal profile stays unavailable until explicit refresh and never blocks import or invents thresholds", () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  const html = renderToStaticMarkup(React.createElement(FiscalProfile, { cuit: "20123456786", fingerprint: null, environment: null }));
  expect(html).not.toContain("Martin"); expect(html).toContain("La actualización del perfil es explícita");
  expect(html).toContain("Podés importar Excel sin consultar ARCA"); expect(html).toContain("Escalas oficiales no configuradas"); expect(html).toContain("no disponibles hasta una consulta satisfactoria"); expect(html).not.toContain("PRIVATE KEY"); expect(fetch).not.toHaveBeenCalled(); fetch.mockRestore();
});
