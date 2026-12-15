import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import ImportForm, { SimulationSummary } from "./import-form";
import { RowValues } from "./row-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import type { InvoiceEditableDraft } from "@/lib/invoice-import/contract";
it("distinguishes simulated A/B totals from unverified sales without any dispatch controls", () => {
  const html = renderToStaticMarkup(createElement(SimulationSummary, { result: {
    groups: {
      A: { count: 1, net: 10000, iva: 2100, total: 12100 },
      B: { count: 1, net: 10000, iva: 1050, total: 11050 },
      C: { count: 0, net: 0, iva: 0, total: 0 },
    },
    registered: 1, ready: { count: 2, net: 20000, iva: 3150, total: 23150 },
    review: { count: 2, total: 50000 }, problems: [{ row: 7, reason: "Revisar importes" }],
  } }));
  for (const text of ["Simulación del lote", "A 1 · B 1 · C 0", "$ 231,50", "$ 31,50", "IVA sin verificar", "$ 500,00", "Fila 7", "Revisar importes"]) {
    expect(html).toContain(text);
  }
  expect(html).not.toMatch(/<form|<button|href=/);
});

const draft: InvoiceEditableDraft = { row: 3, externalReference: "unchangeable", date: "fecha inválida", recipientMode: "consumer_final", recipientName: "", recipientCuit: "", description: "Servicio", concept: "2", quantity: "", unitPrice: "12.34", total: "inválido", taxRate: "", serviceFrom: "", serviceTo: "", paymentDue: "" };
it("exposes all 13 independent inline fields including raw invalid and blank values", () => {
  const html = renderToStaticMarkup(createElement(RowValues, { draft, errors: [], busy: false, readOnly: false, onEditing: () => {}, onChange: () => {} }));
  expect(html.match(/<button/g)).toHaveLength(13);
  for (const label of ["Fecha fiscal", "Modo de destinatario", "Nombre del destinatario", "CUIT del destinatario", "Descripción", "Concepto", "Cantidad", "Precio unitario (pesos)", "Total (pesos)", "Alícuota IVA", "Servicio desde", "Servicio hasta", "Vencimiento de pago"]) expect(html).toContain(`aria-label="Editar ${label} de fila 3"`);
  expect(html).toContain("fecha inválida"); expect(html).toContain("inválido");
  expect(html).toContain("Datos fiscales y destinatario");
  expect(html).not.toContain('aria-invalid="true"');
  expect(html).toContain('data-slot="button"');
  expect(html).not.toContain("unchangeable"); expect(html).not.toContain("Editar fila");
});
it("labels both fields visibly when the identified recipient is blank", () => {
  const html = renderToStaticMarkup(createElement(RowValues, {
    draft: { ...draft, recipientMode: "identified" },
    errors: [],
    busy: false,
    readOnly: false,
    onEditing: () => {},
    onChange: () => {},
  }));
  expect(html).toMatch(/>Nombre o razón social<\/span><button[^>]+aria-label="Editar Nombre del destinatario de fila 3"/);
  expect(html).toMatch(/>CUIT<\/span><button[^>]+aria-label="Editar CUIT del destinatario de fila 3"/);
});
it("renders existing invoice values without edit paths and disables all pending inputs", () => {
  const props = { draft, errors: [], busy: false, readOnly: true, onEditing: () => {}, onChange: () => {} };
  const html = renderToStaticMarkup(createElement(RowValues, props));
  expect(html).not.toContain("<button"); expect(html).not.toContain("<input"); expect(html).toContain("solo lectura");
  const busy = renderToStaticMarkup(createElement(RowValues, { ...props, readOnly: false, busy: true }));
  expect(busy.match(/disabled=""/g)).toHaveLength(13);
});
it("keeps exact selection on both multipart requests and never invokes persisted deletion or emission", () => {
  const source = readFileSync(new URL("./import-form.tsx", import.meta.url), "utf8");
  expect(source).toContain('data.append("selection", JSON.stringify(nextSelection))');
  expect(source).toContain('pending.current || (mode === "confirm"');
  expect(source).toContain('void submit("preview", nextSelection, overrides)');
  expect(source).toContain('return submit("preview", selection, nextOverrides)');
  expect(source).toContain('includedDrafts(drafts, nextSelection).length > 0');
  expect(source).toContain("version !== requestVersion.current");
  expect(source).toContain("setSelection(emptySelection())");
  expect(source).not.toContain("Editar fila");
  expect(source).not.toMatch(/DELETE|\/approve|\/emit|RowEditor/);
});
it("presents preparation with collapsed rules and defers preview until validation", () => {
  const html = renderToStaticMarkup(createElement(ImportForm, { clients: [] }));
  expect(html).toContain('aria-label="Controles de importación"');
  expect(html).toContain('<summary>Reglas de la plantilla</summary>');
  expect(html).not.toContain('<details open');
  expect(html).toContain('<aside');
  expect(html).toContain('aria-describedby="file-help"');
  expect(html).not.toContain("Vista previa · sin guardar");
  expect(html).not.toContain("Todavía no hay filas para revisar");
  expect(html).not.toContain('<tbody>');
  expect(html).not.toContain("DEMO-001");
  expect(html).not.toMatch(/class="btn|overflow-x-auto|space-y-4/);
});
it("keeps preview scrolling local and confirmation explicitly approving after revalidation", () => {
  const source = readFileSync(new URL("./import-form.tsx", import.meta.url), "utf8");
  expect(source).toContain('aria-label="Vista previa completa; desplazamiento horizontal"');
  expect(source).toContain('aria-labelledby={pages > 1 ? "preview-page-label" : undefined}');
  expect(source).toContain('id="preview-page-label"');
  expect(source).toContain('aria-busy={busy}');
  expect(source).toContain('disabled={busy || !valid}');
  expect(source).toContain('data.append("binding", preview.binding)');
  expect(source).toContain('Confirmar y aprobar');
  expect(source).toContain('Reintentar validación');
  expect(source).toContain('Validando cambios…');
  expect(source).toContain('setValidated(false)');
  expect(source).toContain('requestVersion.current');
});
it("preserves generated shadcn composition, variants, slots and prop forwarding with local styling", () => {
  const button = renderToStaticMarkup(createElement(Button, { asChild: true, variant: "outline", size: "sm" }, createElement("a", { href: "/synthetic" }, "Enlace")));
  expect(button).toContain('<a '); expect(button).toContain('href="/synthetic"');
  expect(button).toContain('data-slot="button"'); expect(button).toContain('data-variant="outline"'); expect(button).toContain('data-size="sm"');
  const input = renderToStaticMarkup(createElement(Input, { disabled: true, "aria-label": "Valor", defaultValue: "raw" }));
  expect(input).toContain('data-slot="input"'); expect(input).toContain('value="raw"'); expect(input).toContain('disabled=""');
  const table = renderToStaticMarkup(createElement(Table, null, createElement(TableBody, null, createElement(TableRow, null, createElement(TableCell, null, "Valor")))));
  for (const slot of ["table-container", "table", "table-body", "table-row", "table-cell"]) expect(table).toContain(`data-slot="${slot}"`);
});
it("requires a selected issuer before downloading or previewing a workbook", () => {
  const html = renderToStaticMarkup(createElement(ImportForm, { clients: [] }));
  expect(html).toContain("Importar ventas desde Excel");
  expect(html).toContain("Seleccione una empresa");
  expect(html).toContain("Generar vista previa");
  expect(html).not.toContain("/api/invoice-import/template?clientId=");
  expect(html).not.toContain("Confirmar aprueba sin emitir");
});
it("rejects direct unknown, empty and repeated issuer props rather than falling back to a sole company", () => {
  const client = { id: "11111111-1111-4111-8111-111111111111", razonSocial: "Synthetic sole company", cuit: "20123456786" };
  for (const initialClientId of ["", "unknown", "22222222-2222-4222-8222-222222222222", [client.id], [client.id, client.id]]) {
    const html = renderToStaticMarkup(createElement(ImportForm, { clients: [client], initialClientId }));
    expect(html).not.toContain("/api/invoice-import/template?clientId=");
    expect(html).toContain("Seleccione una empresa");
  }
  const absent = renderToStaticMarkup(createElement(ImportForm, { clients: [client] }));
  expect(absent).toContain(`/api/invoice-import/template?clientId=${client.id}`);
});
it("scopes the downloadable template to the selected existing issuer", () => {
  const html = renderToStaticMarkup(createElement(ImportForm, { clients: [{ id: "synthetic-id", razonSocial: "Synthetic issuer", cuit: "20123456786" }], initialClientId: "synthetic-id" }));
  expect(html).toContain("/api/invoice-import/template?clientId=synthetic-id");
  expect(html).toContain("Servicio desde");
  expect(html).toContain("Vencimiento de pago");
  expect(html).toContain("Una fila por factura");
});
