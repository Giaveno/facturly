import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import ImportForm from "@/app/(app)/invoice-import/import-form";
import UploadForm from "@/app/upload-form";
it("extends the existing upload entry and scopes Excel navigation to its selected issuer", () => {
  const clients = [{ id: "synthetic-client", razonSocial: "Synthetic issuer", cuit: "20123456786" }];
  const upload = renderToStaticMarkup(createElement(UploadForm, { clients }));
  expect(upload).toContain('/invoice-import?clientId=synthetic-client');
  expect(upload).toContain("Fotos de comprobantes");
  const intake = renderToStaticMarkup(createElement(ImportForm, { clients }));
  expect(intake).toContain("/api/invoice-import/template?clientId=synthetic-client");
  expect(intake).toContain("Servicio desde");
  expect(intake).toContain("Servicio hasta");
  expect(intake).toContain("Vencimiento de pago");
  expect(intake).toContain("El envío fiscal se realiza después");
  expect(intake).not.toContain("/api/rows/");
});
it("does not offer a template for an unselected issuer or claim an empty form was imported", () => {
  const html = renderToStaticMarkup(createElement(ImportForm, { clients: [] }));
  expect(html).toContain("Seleccione una empresa");
  expect(html).not.toContain("/api/invoice-import/template?clientId=");
  expect(html).not.toContain("Revisar facturas importadas");
  expect(html).toMatch(/<button\b(?=[^>]*\stype="submit")(?=[^>]*\sdisabled="")[^>]*>Generar vista previa</);
  expect(html).not.toContain('aria-label="Vista previa de facturas"');
});
