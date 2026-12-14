import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DashboardEvolution } from "./dashboard-evolution";
import { buildDashboardEvolution } from "@/lib/dashboard/evolution";
import { aggregateDashboard } from "@/lib/dashboard/aggregate";

it("uses the source two-row dashboard composition without the rolling portfolio", () => {
  const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  expect(page).toContain("styles.mainGrid");
  expect(page).toContain("styles.bottomGrid");
  expect(page).toContain("<DashboardCompanies");
  expect(page).toContain("<DashboardNextStep");
  expect(page).not.toContain("PortfolioView");
});
it("uses source bar geometry and a closed accessible coverage disclosure", () => {
  const metrics = aggregateDashboard([], [], "2026-01-15");
  metrics.months[11]!.totals = [{ currency: "PES", totalCentavos: 10000 }];
  const model = buildDashboardEvolution({ status: "ready", asOf: "2026-01-15", clients: [{ status: "ready", client: { id: "a", cuit: "20123456786", razonSocial: "A", condicionIva: "ri" }, asOf: "2026-01-15", metrics, sources: null, warnings: [], imports: [], threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" } }] });
  const html = renderToStaticMarkup(React.createElement(DashboardEvolution, { model }));
  expect(html).toContain('viewBox="0 0 660 220"');
  expect(html).toContain('width="34"');
  expect(html).toContain('rx="5"');
  expect(html).toContain('y1="177"');
  expect(html).toContain('y="202"');
  expect(html).toContain("Total observado");
  expect(html).toContain("<details");
  expect(html).toContain("Ver datos y cobertura");
  expect(html).not.toContain("<details open");
  expect(html).toContain('x="576"');
  expect(html).toContain('>ene</text>');
});
it("pins the reference responsive metrics without hiding operational navigation", () => {
  const css = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
  const page = css("./dashboard-page.module.css");
  expect(page).toContain("minmax(0, 1fr) 285px");
  expect(page).toContain("minmax(0, 1fr) 325px");
  expect(page).toContain("minmax(0, 1fr) 250px");
  expect(page).toContain("max-width: 1050px");
  const kpis = css("./dashboard-kpis.module.css");
  for (const metric of ["gap: 17px", "padding: 20px 21px", "min-height: 155px", "font-size: 26px", "min-height: 165px", "min-height: 140px"]) expect(kpis).toContain(metric);
  const chart = css("./dashboard-evolution.module.css");
  for (const height of ["height: 221px", "height: 250px", "height: 150px"]) expect(chart).toContain(height);
  const activity = css("./dashboard-activity.module.css");
  expect(activity).toContain("height: 27px"); expect(activity).toContain("left: 13px");
  expect(activity).toContain("padding: 0 21px 7px");
  expect(css("./dashboard-next-step.module.css")).not.toContain("display: none");
});
