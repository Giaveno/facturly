import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "./dialog";
import { Button } from "./button";

it("forwards the official controlled primitive trigger and unmounts closed portal content", () => {
  const html = renderToStaticMarkup(createElement(Dialog, { open: false },
    createElement(DialogTrigger, { asChild: true }, createElement(Button, { variant: "outline", disabled: true }, "Reabrir")),
    createElement(DialogContent, null, createElement(DialogTitle, null, "Contenido cerrado"))));
  expect(html).toContain('data-slot="dialog-trigger"');
  expect(html).toContain('data-variant="outline"');
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('disabled=""');
  expect(html).not.toContain("Contenido cerrado");
});

it("renders accessible public title, description, header, footer and close slots", () => {
  const html = renderToStaticMarkup(createElement(Dialog, null,
    createElement(DialogHeader, { className: "synthetic-header" }, createElement(DialogTitle, null, "Ventas"), createElement(DialogDescription, null, "Archivo y empresa")),
    createElement(DialogFooter, { showCloseButton: true }, createElement(DialogClose, { disabled: true }, "Volver"))));
  for (const slot of ["dialog-header", "dialog-title", "dialog-description", "dialog-footer", "dialog-close"]) expect(html).toContain(`data-slot="${slot}"`);
  expect(html).toContain("synthetic-header");
  expect(html).toContain("Cerrar");
  expect(html).toContain('disabled=""');
});

it("keeps the audited shadcn portal and existing select layer ordering without decorative motion", () => {
  const source = readFileSync(new URL("./dialog.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("./dialog.module.css", import.meta.url), "utf8");
  const select = readFileSync(new URL("./select.css", import.meta.url), "utf8");
  expect(source).toContain('import { Dialog as DialogPrimitive } from "radix-ui"');
  expect(source).toContain('import { cn } from "@/lib/utils"');
  expect(source).toContain("<DialogPortal");
  expect(source).toContain("<DialogOverlay />");
  expect(source).toContain("showCloseButton = true");
  expect(source).not.toMatch(/forceMount|showModal|addEventListener/);
  expect(css.match(/z-index: 50/g)).toHaveLength(2);
  expect(select).toContain("z-index: 100");
  expect(css).not.toMatch(/animation|zoom|fade/);
});
