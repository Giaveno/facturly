import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import ReviewWorkbench from "../src/app/(app)/review/review-workbench";
import EmissionControls from "../src/app/(app)/review/emission-controls";
import type { ReviewInvoiceRow } from "../src/lib/review/read-model";
import { parseReviewQuery } from "../src/lib/review/query";
import "../src/app/globals.css";

const batch = "00000000-0000-4000-8000-000000000010";
const rows: ReviewInvoiceRow[] = [1, 2].map(index => ({
  rowId: `00000000-0000-4000-8000-00000000000${index}`,
  invoiceId: `00000000-0000-4000-8000-00000000002${index}`,
  batchId: batch, batchName: "Servicios de noviembre", invoiceStatus: "APPROVED", status: "CONFIDENT",
  clientId: "company", razonSocial: "Emisor sintético", issuerCuit: "20123456786", ptoVta: 3, issuerCondition: "monotributista",
  recipientMode: "identified", recipientModeSource: "excel", cuit: "30710145764", cuitSource: null, taxRate: null,
  fields: { name: `Destinatario sintético ${index}`, amount: index * 125000, date: "2026-11-06" }, confidence: {}, manualFields: [], blocked: false, failed: false, error: null, flagged: false,
  source: { kind: "excel", fileName: "sintetico.xlsx", fileRow: index + 2, externalReference: `TEST-${index}`, revision: 1, data: { row: index + 2, externalReference: `TEST-${index}`, date: "2026-11-06", recipientMode: "identified", recipientName: `Destinatario sintético ${index}`, recipientCuit: "30710145764", description: "Consultoría sintética", concept: 2, quantity: "1", unitPriceCentavos: index * 125000, totalCentavos: index * 125000, taxRate: null, serviceFrom: "2026-11-01", serviceTo: "2026-11-06", paymentDue: "2026-11-10" } },
}));
function Fixture() {
  const params = new URLSearchParams(location.search);
  const mode = params.get("mode");
  const [environment, setEnvironment] = useState<"production" | "homologacion" | undefined>(params.get("environment") === "production" ? "production" : params.get("environment") === "unknown" ? undefined : "homologacion");
  const [selected, setSelected] = useState(0);
  const selectedRow = rows[selected];
  const originalRow = rows[0];
  if (!selectedRow || !originalRow) throw new Error("Faltan las facturas sintéticas de la prueba");
  if (mode === "controls" || !environment) return <main className="page-content"><button onClick={() => setSelected(value => 1 - value)}>Cambiar factura sintética</button><button onClick={() => setEnvironment(value => value === "production" ? "homologacion" : "production")}>Cambiar entorno sintético</button><EmissionControls kind="invoice" id={selectedRow.invoiceId} environment={environment} context={{ issuer: selectedRow.razonSocial, issuerCuit: selectedRow.issuerCuit, pointOfSale: selectedRow.ptoVta, recipient: selectedRow.fields.name, amount: selected ? "$ 2.500,00" : "$ 1.250,00" }} ready /></main>;
  if (mode === "ticket") return <ReviewWorkbench rows={[{ ...originalRow, source: undefined, invoiceStatus: "PENDING", recipientModeSource: "manual" }]} environment={environment} />;
  const query = parseReviewQuery({ batch, status: "ready" });
  return <ReviewWorkbench rows={rows} environment={environment} batchId={batch} pagination={{ rows, query, counts: { pending: 1, reviewed: 0, ready: 30, processing: 3, problems: 1, rejected: 0, history: 2 }, total: 30, page: 1, pageCount: 2, missingTicket: false, companies: [{ id: "company", name: "Emisor sintético" }], batches: [{ id: batch, name: "Servicios de noviembre", clientId: "company" }] }} />;
}
const root = document.getElementById("root");
if (!root) throw new Error("Falta el contenedor de prueba");
createRoot(root).render(<Fixture />);
