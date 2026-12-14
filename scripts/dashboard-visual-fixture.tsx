import React from "react";
import { createRoot } from "react-dom/client";
import { ClientSummary, PortfolioView } from "../src/app/(app)/dashboard/presentation";
import ImportForm from "../src/app/(app)/clients/[id]/import-form";
import FiscalProfile from "../src/app/(app)/clients/[id]/fiscal-profile";
import { aggregateDashboard } from "../src/lib/dashboard/aggregate";
import type { ClientDashboard, PortfolioDashboardResult } from "../src/lib/dashboard/service";
import "../src/app/globals.css";

const clientId = "00000000-0000-4000-8000-000000000001";
const emptyMetrics = aggregateDashboard([], [], "2026-11-03");
const populated: ClientDashboard = {
  status: "ready",
  client: { id: clientId, cuit: "30710145764", razonSocial: "Empresa sintética del dashboard", condicionIva: "monotributista" },
  asOf: "2026-11-03",
  metrics: {
    currentMonth: { ...emptyMetrics.currentMonth, documentCount: 2, lastDocumentDate: "2026-11-03", totals: [{ currency: "PES", totalCentavos: 3000000 }, { currency: "DOL", totalCentavos: -12500 }] },
    rolling12: { ...emptyMetrics.rolling12, coverage: "partial", covered: [{ from: "2026-10-01", to: "2026-10-31" }], documentCount: 9, lastDocumentDate: "2026-11-03", totals: [{ currency: "PES", totalCentavos: 254650000 }, { currency: "DOL", totalCentavos: -12500 }] },
    months: emptyMetrics.months.map(month => month.from === "2026-10-01" ? { ...month, coverage: "full", covered: [{ from: month.from, to: month.to }], uncovered: [], totals: [{ currency: "PES", totalCentavos: 0 }, { currency: "DOL", totalCentavos: 0 }] } : month.from === "2026-11-01" ? { ...month, documentCount: 2, lastDocumentDate: "2026-11-03", totals: [{ currency: "PES", totalCentavos: 3000000 }, { currency: "DOL", totalCentavos: -12500 }] } : month),
  },
  warnings: [],
  sources: { localDocuments: 1, importedDocuments: 9, bothDocuments: 1, localUpdatedAt: "2026-11-03T12:00:00Z", lastImportedAt: "2026-11-03T13:00:00Z" },
  imports: [{ id: "00000000-0000-4000-8000-000000000002", issuerCuit: "30710145764", from: "2026-10-01", to: "2026-10-31", coverageDeclared: true, documentCount: 9, newCount: 8, matchedCount: 1, createdAt: "2026-11-03T13:00:00Z" }],
  threshold: { status: "unavailable", reason: "OFFICIAL_THRESHOLDS_NOT_CONFIGURED" },
};
const scenario = new URLSearchParams(location.search).get("scenario");
const dashboard: ClientDashboard = scenario === "conflict" ? { ...populated, metrics: null, sources: null, warnings: ["CONFLICTING_IDENTITY"] } : scenario === "empty" ? { ...populated, metrics: emptyMetrics, imports: [], sources: { localDocuments: 0, importedDocuments: 0, bothDocuments: 0, localUpdatedAt: null, lastImportedAt: null } } : populated;
const portfolio: PortfolioDashboardResult = scenario === "setup" ? { status: "setup-required" } : { status: "ready", asOf: dashboard.asOf, clients: scenario === "empty" ? [] : [dashboard] };
const element = document.getElementById("root");
if (!element) throw new Error("Missing dashboard fixture root");
createRoot(element).render(<div className="app-shell"><div className="app-main"><main className="page-content"><h1>{location.pathname === "/dashboard" ? "Dashboard de clientes" : dashboard.client.razonSocial}</h1>{location.pathname === "/dashboard" ? <PortfolioView result={portfolio} /> : <><ClientSummary dashboard={dashboard} /><FiscalProfile cuit={dashboard.client.cuit} fingerprint={"a".repeat(64)} environment="production" /><ImportForm clientId={clientId} /></>}</main></div></div>);
