import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { DashboardActivityEvent, DashboardActivityResult } from "@/lib/dashboard/activity";
import { DashboardActivity } from "./dashboard-activity";

function render(result: DashboardActivityResult) {
  return renderToStaticMarkup(React.createElement(DashboardActivity, { result }));
}

it("renders only the four fixed business labels and explicit global scope", () => {
  const entries: { action: DashboardActivityEvent["action"]; label: string }[] = [
    { action: "invoice.approved", label: "Comprobante aprobado" },
    { action: "invoice.rejected", label: "Comprobante rechazado" },
    { action: "batch.renamed", label: "Nombre de lote actualizado" },
    { action: "batch.closed", label: "Lote cerrado" },
  ];
  for (const { action, label } of entries) {
    const event = { id: "SENSITIVE_ID_SENTINEL", action, createdAt: "2026-11-11T02:30:00.000Z",
      actor: "SENSITIVE_ACTOR_SENTINEL", payload: { reason: "SENSITIVE_REJECTION_SENTINEL" },
      invoiceId: "SENSITIVE_INVOICE_SENTINEL", rowId: "SENSITIVE_ROW_SENTINEL",
    };
    const html = render({ status: "ready", events: [event] });
    expect(html).toContain("<h2>Actividad reciente</h2>");
    expect(html).toContain("Actividad global del estudio · todas las empresas y fechas");
    expect(html).toContain(label);
    expect(html).toContain('<time dateTime="2026-11-11T02:30:00.000Z">10/11/2026, 23:30</time>');
    expect(html).toContain("Hora de Buenos Aires");
    expect(html).not.toMatch(/SENSITIVE|invoice\.approved|invoice\.rejected|batch\.renamed|batch\.closed|Ver todo|href=|<button|credentials|auth\./);
    expect(html).not.toContain("Sin actividad registrada para estos eventos");
  }
});

it("distinguishes empty evidence from unavailable evidence without fabricated events", () => {
  const empty = render({ status: "ready", events: [] });
  const unavailable = render({ status: "unavailable" });
  expect(empty).toContain("Sin actividad registrada para estos eventos");
  expect(empty).not.toContain("No se pudo cargar la actividad reciente");
  expect(unavailable).toContain("No se pudo cargar la actividad reciente");
  expect(unavailable).not.toContain("Sin actividad registrada para estos eventos");
  for (const html of [empty, unavailable]) {
    expect(html).toContain("Actividad global del estudio · todas las empresas y fechas");
    expect(html).not.toMatch(/<time|<li[ >]|href=|<button|Ver todo/);
  }
});

it("preserves model order and renders one semantic list entry per event", () => {
  const html = render({ status: "ready", events: [
    { id: "3", action: "batch.closed", createdAt: "2026-11-11T02:30:00.000Z" },
    { id: "2", action: "invoice.rejected", createdAt: "2026-11-11T02:30:00.000Z" },
    { id: "1", action: "invoice.approved", createdAt: "2020-01-01T00:00:00.000Z" },
  ] });
  expect(html.match(/<li[ >]/g)).toHaveLength(3);
  expect(html.indexOf("Lote cerrado")).toBeLessThan(html.indexOf("Comprobante rechazado"));
  expect(html.indexOf("Comprobante rechazado")).toBeLessThan(html.indexOf("Comprobante aprobado"));
  expect(html).toContain("31/12/2019, 21:00");
});
