import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DashboardFilters } from "./dashboard-filters";
it("provides local GET controls with submit and recovery, without navigation preference", () => {
  const html = renderToStaticMarkup(React.createElement(DashboardFilters, { companies: [{ id: "a", razonSocial: "Empresa real" }], query: { status: "ready", company: "a", month: "2026-10" }, asOf: "2026-11-11" }));
  expect(html).toContain('method="get"'); expect(html).toContain('action="/dashboard"');
  expect(html).toContain('name="company"'); expect(html).toContain('name="month"');
  expect(html).toContain("Empresa real"); expect(html).toContain("octubre de 2026");
  expect(html).toContain('type="submit"'); expect(html).toContain('href="/dashboard"');
  expect(html).not.toContain("clientId");
});
it("shows filter errors explicitly instead of reporting all companies", () => {
  const html = renderToStaticMarkup(React.createElement(DashboardFilters, { companies: null, query: { status: "unavailable" }, asOf: "2026-11-11" }));
  expect(html).toContain("No se pudo validar la empresa"); expect(html).toContain('role="alert"');
});
