import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Dialog } from "@/components/ui/dialog";
import { SalesPreviewContent, SalesPreviewDialog, shouldRecoverSalesPreviewFocus } from "./sales-preview-dialog";

const recoverableFocus: Parameters<typeof shouldRecoverSalesPreviewFocus>[0] = {
  previousBusy: false,
  busy: true,
  open: true,
  editing: false,
  connected: true,
  visible: true,
  owned: true,
  activeFocus: "body",
};

it.each([true, false])("recovers orphaned owned focus when busy becomes %s, not an enabled or foreign target", busy => {
  const transition = { ...recoverableFocus, previousBusy: !busy, busy };
  expect(shouldRecoverSalesPreviewFocus(transition)).toBe(true);
  expect(shouldRecoverSalesPreviewFocus({ ...transition, activeFocus: "disabled-owned" })).toBe(true);
  const preserved: Parameters<typeof shouldRecoverSalesPreviewFocus>[0]["activeFocus"][] = ["enabled-inside", "container", "other-scope", "disabled-other"];
  for (const activeFocus of preserved) {
    expect(shouldRecoverSalesPreviewFocus({ ...transition, activeFocus })).toBe(false);
  }
});

it.each([
  { previousBusy: true, busy: true },
  { previousBusy: false, busy: false },
  { open: false },
  { editing: true },
  { connected: false },
  { visible: false },
  { owned: false },
])("preserves focus when recovery is ineligible: %j", guard => {
  const orphaned: Parameters<typeof shouldRecoverSalesPreviewFocus>[0]["activeFocus"][] = ["body", "disabled-owned"];
  for (const activeFocus of orphaned) {
    expect(shouldRecoverSalesPreviewFocus({ ...recoverableFocus, ...guard, activeFocus })).toBe(false);
  }
});

const presentation = {
  busy: false,
  editing: false,
  fileName: "ventas-sintéticas.xlsx",
  issuer: "Empresa sintética",
  feedback: createElement("div", { role: "alert" }, "Fila 8: revise la fecha"),
  children: createElement("div", { role: "region", "aria-label": "Tabla editable" }, "Datos reales"),
  footer: createElement("button", { disabled: true }, "Confirmar y aprobar"),
};

it("renders production modal content with source identity, actual feedback, table region and actions", () => {
  const html = renderToStaticMarkup(createElement(Dialog, null, createElement(SalesPreviewContent, { ...presentation, onDismiss: () => {} })));
  for (const copy of ["Vista previa · Ventas nuevas", presentation.fileName, presentation.issuer, "Fila 8: revise la fecha", "Datos reales", "Volver", "Confirmar y aprobar"]) expect(html).toContain(copy);
  expect(html.match(/role="alert"/g)).toHaveLength(1);
  expect(html).toContain('aria-label="Cerrar vista previa"');
  expect(html.indexOf("Datos reales")).toBeLessThan(html.indexOf("Confirmar y aprobar"));
  expect(html).toContain('data-slot="dialog-title"');
  expect(html).toContain('data-slot="dialog-description"');
});

it("disables both presentation dismissal buttons while busy or editing", () => {
  for (const lock of [{ busy: true, editing: false }, { busy: false, editing: true }]) {
    const html = renderToStaticMarkup(createElement(Dialog, null, createElement(SalesPreviewContent, { ...presentation, ...lock, footer: null, onDismiss: () => {} })));
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  }
});

it("keeps actual receipt/error feedback on the page without a preview or duplicate modal", () => {
  const html = renderToStaticMarkup(createElement(SalesPreviewDialog, { ...presentation, available: false, feedback: createElement("div", { role: "status" }, createElement("a", { href: "/invoices?synthetic=ready" }, "Importación confirmada")) }));
  expect(html.match(/role="status"/g)).toHaveLength(1);
  expect(html).toContain('href="/invoices?synthetic=ready"');
  expect(html).not.toContain("Reabrir");
  expect(html).not.toContain("Datos reales");
});

it("exposes a real reopen trigger but does not claim SSR can render portaled content", () => {
  const html = renderToStaticMarkup(createElement(SalesPreviewDialog, { ...presentation, available: true }));
  expect(html).toContain("Reabrir vista previa");
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toContain('aria-expanded="true"');
  expect(html).not.toContain("Datos reales");
});

it("scopes dismissal to Dialog callbacks and retains the parent-owned preview outside UI state", () => {
  const source = readFileSync(new URL("./sales-preview-dialog.tsx", import.meta.url), "utf8");
  expect(source).toContain("const locked = props.busy || props.editing");
  expect(source).toContain("if (!locked) setOpen(next)");
  expect(source).toContain("onEscapeKeyDown={event => { if (locked) event.preventDefault(); }}");
  expect(source).toContain("onPointerDownOutside={event => { if (locked) event.preventDefault(); }}");
  expect(source).toContain("{!open && props.feedback}");
  expect(source).toContain("{feedback}");
  expect(source).toContain("available ? <SalesPreviewSession");
  expect(source).not.toMatch(/forceMount|showModal|addEventListener|setPreview|setFile|setOverrides|setSelection|fetch\(/);
});
