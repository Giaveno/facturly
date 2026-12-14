import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import ImportForm from "./import-form";

it("presents the original sales preparation hierarchy without a fabricated preview", () => {
  const html = renderToStaticMarkup(createElement(ImportForm, { clients: [] }));
  for (const copy of ["Importar ventas desde Excel", "Una fila, una factura. Prepará tus ventas sin volver a cargarlas a mano.", "Preparar archivo", "Revisar vista previa", "Confirmar y aprobar", "Usá la plantilla de Facturly", "Subí tu Excel de ventas nuevas", "Ningún archivo seleccionado", "Ventas nuevas, listas para emitir", "¿Ya fueron facturadas en ARCA?"]) expect(html).toContain(copy);
  expect(html).toContain("<aside");
  expect(html.indexOf("Usá la plantilla")).toBeLessThan(html.indexOf('id="invoice-file"'));
  expect(html).toContain('href="/clients"');
  expect(html).not.toContain("Todavía no hay filas");
  expect(html).not.toContain("Usar ventas de ejemplo");
  expect(html).not.toContain("<tbody");
  expect(html).not.toContain('role="dialog"');
});

it("keeps a compact historical import link before the form on narrow screens", () => {
  const html = renderToStaticMarkup(createElement(ImportForm, { clients: [] }));
  const notice = html.indexOf("Los comprobantes ya facturados en ARCA");
  expect(notice).toBeGreaterThanOrEqual(0);
  expect(notice).toBeLessThan(html.indexOf("<form"));
  expect(html.slice(notice, html.indexOf("<form"))).toMatch(/<a[^>]*href="\/clients"[^>]*>Ir a empresas<\/a>/);

  const css = readFileSync(new URL("./import-form.module.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.historyCompact\s*\{\s*display:\s*none;/);
  expect(css).toMatch(/@media \(max-width: 1050px\)\s*\{\s*\.workbench[^}]*\}\s*\.aside\s*\{\s*display:\s*none;\s*\}\s*\.historyCompact\s*\{\s*display:\s*flex;/);
});

it("matches the original preparation and wide-modal geometry with local responsive styles", () => {
  const css = readFileSync(new URL("./import-form.module.css", import.meta.url), "utf8");
  for (const rule of ["grid-template-columns: minmax(0, 1fr) 310px", "gap: 22px", "padding: 23px", "padding: 20px 23px", "padding: 22px", "min-height: 205px", "padding: 25px", "border-radius: 9px", "width: 48px", "width: 23px", "width: 38px", "margin-bottom: 25px", "max-width: 1050px", "max-width: 760px", "min-height: 185px", "width: 17px", "#fbfdff", "#d1e3f1", "#f0f8ff", "#e30b21", "#b6e0f6"]) expect(css).toContain(rule);
  expect(css).toContain("max-height: 94vh");
  expect(css).toContain(".modal .modalHeader { flex-direction: row; flex-shrink: 0");
  expect(css).toContain(".modal .modalFooter { flex-direction: row; flex-shrink: 0");
  expect(css).not.toMatch(/zoom|fade|@keyframes/);
});

it("preserves the upload, validation and editor guards without inserting status above the table", () => {
  const source = readFileSync(new URL("./import-form.tsx", import.meta.url), "utf8");
  for (const preserved of ['ref={fileInput} id="invoice-file" type="file"', 'accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"', 'disabled={busy || !clientId}', 'disabled={busy || company?.ready === false}', 'const readOnly = disposition === "matched" || disposition === "conflict"', '<RowValues draft={row}', 'onEditing={setEditing}', 'disabled={busy || !valid}', 'data-reserved={!canRetry}']) expect(source).toContain(preserved);
  expect(source).not.toContain("Edición en curso");
  const previewBody = source.slice(source.indexOf("{preview && <section"));
  expect(previewBody).not.toMatch(/role="status"|role="alert"|issuePopover/);
});
